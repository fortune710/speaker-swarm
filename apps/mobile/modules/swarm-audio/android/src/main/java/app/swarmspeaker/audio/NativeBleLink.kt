package app.swarmspeaker.audio

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothSocket
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import java.util.UUID
import java.util.concurrent.LinkedBlockingQueue

/**
 * The phone side of the Bluetooth LE data link (ADR 0005). Finds the Bluetooth-mode room whose advert is
 * `...8000-0001` + the code hash, connects over GATT, reads the PSM characteristic and opens an L2CAP
 * channel (API 29+), or uses the GATT write/notify characteristics when the PSM is 0 or L2CAP fails.
 * Bytes in and out are the framed stream; framing lives in TypeScript (`ble/frame.ts`).
 * NOT verified on a device and not compiled in CI: treat as a first draft for the hardware spike.
 */
@SuppressLint("MissingPermission") // BLUETOOTH_CONNECT/SCAN are requested by the JS layer before use
class NativeBleLink(
  context: Context,
  private val onOpen: () -> Unit,
  private val onData: (ByteArray) -> Unit,
  private val onClose: (String?) -> Unit,
) {
  private val adapter = (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
  private val appContext = context.applicationContext
  private val main = Handler(Looper.getMainLooper())
  private var scan: ScanCallback? = null
  private var gatt: BluetoothGatt? = null
  private var rx: BluetoothGattCharacteristic? = null
  private var tx: BluetoothGattCharacteristic? = null
  private var socket: BluetoothSocket? = null
  private val outbox = LinkedBlockingQueue<ByteArray>()
  private var writer: Thread? = null
  @Volatile private var closed = true
  @Volatile private var opened = false
  private var mtu = 23
  private var timeout: Runnable? = null

  companion object {
    private const val ADVERT_PREFIX = "5357524d-5350-4b52-8000-0001"
    private val SERVICE = UUID.fromString("5357524d-5350-4b52-8000-00000000ffff")
    private val PSM_CHAR = UUID.fromString("5357524d-5350-4b52-8000-00000000fff0")
    private val RX_CHAR = UUID.fromString("5357524d-5350-4b52-8000-00000000fff1")
    private val TX_CHAR = UUID.fromString("5357524d-5350-4b52-8000-00000000fff2")
    private val CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

    /** FNV-1a over `swarm.ble.v1:` + the upper-cased code (same as `hashRoomCode` in TypeScript). */
    fun hash(code: String): Long {
      var h = 0x811c9dc5L
      for (b in "swarm.ble.v1:${code.uppercase()}".toByteArray(Charsets.UTF_8)) {
        h = h xor (b.toLong() and 0xff)
        h = (h * 0x01000193L) and 0xffffffffL
      }
      return h
    }
  }

  fun open(code: String) {
    close(null, false)
    val a = adapter ?: return fail("bluetooth unsupported")
    if (!a.isEnabled) return fail("bluetooth off")
    closed = false
    opened = false
    val uuid = UUID.fromString(ADVERT_PREFIX + String.format("%08x", hash(code)))
    val cb = object : ScanCallback() {
      override fun onScanResult(callbackType: Int, result: ScanResult) {
        if (gatt != null) return
        stopScan()
        connect(result.device)
      }
      override fun onScanFailed(errorCode: Int) = fail("scan failed ($errorCode)")
    }
    scan = cb
    val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(uuid)).build()
    a.bluetoothLeScanner?.startScan(listOf(filter), ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), cb)
      ?: return fail("scanner unavailable")
    val t = Runnable { fail("room not found nearby") }
    timeout = t
    main.postDelayed(t, 15_000)
  }

  fun write(bytes: ByteArray) {
    if (closed || !opened) return
    outbox.offer(bytes)
  }

  fun close() = close(null, true)

  private fun stopScan() {
    scan?.let { adapter?.bluetoothLeScanner?.stopScan(it) }
    scan = null
  }

  private fun close(reason: String?, notify: Boolean) {
    timeout?.let { main.removeCallbacks(it) }
    timeout = null
    val wasOpen = !closed
    closed = true
    opened = false
    stopScan()
    writer?.interrupt()
    writer = null
    outbox.clear()
    runCatching { socket?.close() }
    socket = null
    runCatching { gatt?.close() }
    gatt = null
    rx = null
    tx = null
    if (wasOpen && notify) onClose(reason)
  }

  private fun fail(reason: String) = close(reason, true)

  private fun markOpen() {
    if (opened || closed) return
    timeout?.let { main.removeCallbacks(it) }
    timeout = null
    opened = true
    onOpen()
  }

  private fun connect(device: BluetoothDevice) {
    gatt = device.connectGatt(appContext, false, object : BluetoothGattCallback() {
      override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
        if (newState == BluetoothProfile.STATE_CONNECTED) g.requestMtu(247)
        else if (newState == BluetoothProfile.STATE_DISCONNECTED && !closed) fail("disconnected")
      }

      override fun onMtuChanged(g: BluetoothGatt, m: Int, status: Int) {
        mtu = m
        g.discoverServices()
      }

      override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
        val s = g.getService(SERVICE) ?: return fail("no Swarm service")
        rx = s.getCharacteristic(RX_CHAR)
        tx = s.getCharacteristic(TX_CHAR)
        val psm = s.getCharacteristic(PSM_CHAR) ?: return openGatt(g)
        g.readCharacteristic(psm)
      }

      @Deprecated("kept for API < 33")
      override fun onCharacteristicRead(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) {
        if (c.uuid != PSM_CHAR) return
        val v = c.value ?: ByteArray(0)
        val psm = if (v.size >= 2) ((v[0].toInt() and 0xff) shl 8) or (v[1].toInt() and 0xff) else 0
        if (psm != 0 && Build.VERSION.SDK_INT >= 29 && openL2cap(device, psm)) return
        openGatt(g)
      }

      @Deprecated("kept for API < 33")
      override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic) {
        if (c.uuid == TX_CHAR && opened) c.value?.let(onData)
      }

      override fun onDescriptorWrite(g: BluetoothGatt, d: BluetoothGattDescriptor, status: Int) {
        if (d.uuid == CCCD && status == 0 && socket == null) {
          startGattWriter(g)
          markOpen()
        } else if (status != 0) fail("notify setup failed ($status)")
      }
    })
  }

  private fun openGatt(g: BluetoothGatt) {
    val t = tx ?: return fail("host has no GATT data path")
    if (rx == null) return fail("host has no GATT data path")
    g.setCharacteristicNotification(t, true)
    val d = t.getDescriptor(CCCD) ?: return fail("no notify descriptor")
    d.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
    g.writeDescriptor(d)
  }

  private fun startGattWriter(g: BluetoothGatt) {
    val r = rx ?: return
    r.writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
    writer = Thread {
      try {
        val chunk = (mtu - 3).coerceAtLeast(20)
        while (!closed) {
          val data = outbox.take()
          var i = 0
          while (i < data.size) {
            val end = minOf(i + chunk, data.size)
            r.value = data.copyOfRange(i, end)
            while (!g.writeCharacteristic(r) && !closed) Thread.sleep(5)
            i = end
          }
        }
      } catch (_: InterruptedException) {
      }
    }.also { it.start() }
  }

  private fun openL2cap(device: BluetoothDevice, psm: Int): Boolean {
    return try {
      val s = device.createInsecureL2capChannel(psm)
      s.connect()
      socket = s
      writer = Thread {
        try {
          val out = s.outputStream
          while (!closed) out.write(outbox.take())
        } catch (_: Exception) {
          if (!closed) fail("link closed")
        }
      }.also { it.start() }
      Thread {
        val buf = ByteArray(2048)
        try {
          val input = s.inputStream
          while (!closed) {
            val n = input.read(buf)
            if (n < 0) break
            onData(buf.copyOf(n))
          }
        } catch (_: Exception) {
        }
        if (!closed) fail("link closed")
      }.start()
      markOpen()
      true
    } catch (_: Exception) {
      socket = null
      false // fall back to GATT
    }
  }
}
