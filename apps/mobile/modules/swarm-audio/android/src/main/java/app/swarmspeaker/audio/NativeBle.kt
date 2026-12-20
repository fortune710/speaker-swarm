package app.swarmspeaker.audio

import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.ParcelUuid
import java.util.UUID

/**
 * Nearby-room discovery. A host advertises one 128-bit service UUID (fixed Swarm prefix plus a
 * hash of the room code); a joiner scans for UUIDs with that prefix, using a masked UUID filter. The mask accepts both
 * modes: `...8000-0000` (cloud/LAN room) and `...8000-0001` (Bluetooth-link room).
 * No name, id or user data is sent. TODO(device check): BLUETOOTH_SCAN needs the neverForLocation
 * manifest flag (config plugin) or Android 12+ may require location permission to deliver results.
 */
class NativeBle(context: Context, private val onSighting: (Map<String, Any>) -> Unit) {
  private val adapter = (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
  private var scanCallback: ScanCallback? = null
  private var advertiseCallback: AdvertiseCallback? = null

  fun state(): String = when {
    adapter == null -> "unsupported"
    !adapter.isEnabled -> "poweredOff"
    else -> "poweredOn"
  }

  fun scanStart() {
    val scanner = adapter?.bluetoothLeScanner ?: return
    scanStop()
    val filter = ScanFilter.Builder()
      .setServiceUuid(ParcelUuid(UUID.fromString("5357524d-5350-4b52-8000-000000000000")),
        ParcelUuid(UUID.fromString("ffffffff-ffff-ffff-ffff-fff000000000")))
      .build()
    val cb = object : ScanCallback() {
      override fun onScanResult(callbackType: Int, result: ScanResult) {
        val uuids = result.scanRecord?.serviceUuids ?: return
        for (u in uuids) onSighting(mapOf("uuid" to u.uuid.toString(), "rssi" to result.rssi))
      }
    }
    scanCallback = cb
    scanner.startScan(listOf(filter), ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), cb)
  }

  fun scanStop() {
    scanCallback?.let { adapter?.bluetoothLeScanner?.stopScan(it) }
    scanCallback = null
  }

  fun advertiseStart(uuid: String) {
    val advertiser = adapter?.bluetoothLeAdvertiser ?: return
    advertiseStop()
    val data = AdvertiseData.Builder()
      .setIncludeDeviceName(false)
      .setIncludeTxPowerLevel(false)
      .addServiceUuid(ParcelUuid(UUID.fromString(uuid)))
      .build()
    val settings = AdvertiseSettings.Builder()
      .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
      .setConnectable(false)
      .build()
    val cb = object : AdvertiseCallback() {}
    advertiseCallback = cb
    advertiser.startAdvertising(settings, data, cb)
  }

  fun advertiseStop() {
    advertiseCallback?.let { adapter?.bluetoothLeAdvertiser?.stopAdvertising(it) }
    advertiseCallback = null
  }
}
