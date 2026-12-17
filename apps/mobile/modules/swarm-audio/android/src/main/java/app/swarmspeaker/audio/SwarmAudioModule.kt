package app.swarmspeaker.audio

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.os.Handler
import android.os.Looper
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.PowerManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Native audio bridge. This is the scaffold P3-04 (foreground service), P3-05 (AudioTrack
 * low-latency playback), P3-06 (unprocessed mic) and P3-07 (Bluetooth routes) build on.
 */
class SwarmAudioModule : Module() {
  private val audioManager: AudioManager?
    get() = appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

  private var player: NativePlayer? = null
  private var mic: NativeMic? = null
  private var ble: NativeBle? = null
  private var lan: NativeLan? = null

  private fun ensureLan(): NativeLan? {
    val context = appContext.reactContext ?: return null
    return lan ?: NativeLan(
      context,
      { r -> sendEvent("lanFound", r) },
      { n -> sendEvent("lanLost", mapOf("fullname" to n)) },
    ).also { lan = it }
  }

  private fun ensureBle(): NativeBle? {
    val context = appContext.reactContext ?: return null
    return ble ?: NativeBle(context) { s -> sendEvent("bleSighting", s) }.also { ble = it }
  }
  private var deviceCallback: AudioDeviceCallback? = null

  private fun routeMap(): Map<String, Any> {
    val outputs = audioManager
      ?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
      ?.map { device: AudioDeviceInfo ->
        mapOf("name" to device.productName.toString(), "type" to device.type.toString())
      }
      ?: emptyList()
    return mapOf("platform" to "android", "outputs" to outputs)
  }

  private fun ensurePlayer(): NativePlayer =
    player ?: NativePlayer { status -> sendEvent("playerStatus", status) }.also { player = it }

  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  private fun releaseLocks() {
    wakeLock?.takeIf { it.isHeld }?.release()
    wifiLock?.takeIf { it.isHeld }?.release()
    wakeLock = null
    wifiLock = null
  }

  override fun definition() = ModuleDefinition {
    Name("SwarmAudio")

    Events("routeChanged", "micChunk", "captureFrame", "nowPlayingChanged", "engineError", "playerStatus", "bleSighting", "lanFound", "lanLost")

    // Route changes (P3-07): Bluetooth speaker connecting or disconnecting, headphones, etc.
    OnStartObserving {
      val cb = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) {
          sendEvent("routeChanged", routeMap())
        }
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) {
          sendEvent("routeChanged", routeMap())
        }
      }
      deviceCallback = cb
      audioManager?.registerAudioDeviceCallback(cb, Handler(Looper.getMainLooper()))
    }
    OnStopObserving {
      deviceCallback?.let { audioManager?.unregisterAudioDeviceCallback(it) }
      deviceCallback = null
    }

    // LAN rooms over NSD (P3-10). Needs CHANGE_WIFI_MULTICAST_STATE / NEARBY_WIFI_DEVICES.
    Function("lanBrowseStart") { ensureLan()?.browseStart() }
    Function("lanBrowseStop") { lan?.browseStop() }
    Function("lanAdvertiseStart") { code: String, port: Int, txt: Map<String, String> ->
      ensureLan()?.advertiseStart(code, port, txt)
    }
    Function("lanAdvertiseStop") { lan?.advertiseStop() }
    AsyncFunction("lanPin") { host: String, port: Int, fingerprint: String -> LanPin.pin(host, port, fingerprint) }

    // Nearby-room discovery over BLE (P3-08). Runtime permissions are requested from JS.
    Function("bleState") { ensureBle()?.state() ?: "unsupported" }
    Function("bleScanStart") { ensureBle()?.scanStart() }
    Function("bleScanStop") { ble?.scanStop() }
    Function("bleAdvertiseStart") { uuid: String -> ensureBle()?.advertiseStart(uuid) }
    Function("bleAdvertiseStop") { ble?.advertiseStop() }

    // Raw mic for calibration (P3-06). RECORD_AUDIO is requested from JS before this is called.
    AsyncFunction("micStart") {
      val context = appContext.reactContext ?: throw IllegalStateException("no context")
      mic?.stop()
      NativeMic(context) { chunk -> sendEvent("micChunk", chunk) }.also { mic = it }.start()
    }
    Function("micStop") {
      mic?.stop()
      mic = null
    }
    Function("micNowMs") { NativeMic.nowMs() }

    // Low-latency player (P3-05).
    AsyncFunction("playerLoad") { url: String, _: Boolean, _: Boolean -> ensurePlayer().load(url) }
    Function("playerPlay") { player?.play() }
    Function("playerPause") { player?.pause() }
    AsyncFunction("playerSeek") { ms: Double -> player?.seek(ms) }
    Function("playerSetRate") { rate: Double -> player?.setRate(rate.toFloat()) }
    Function("playerPosition") { player?.positionMs() ?: 0.0 }
    Function("playerDuration") { player?.durationMs() ?: 0.0 }
    Function("playerLatency") { player?.latencyMs() }
    Function("playerUnderruns") { player?.underruns() ?: 0 }
    Function("playerPushPcm") { bytes: ByteArray, _: Double -> player?.pushPcm(bytes) }
    Function("playerDispose") {
      player?.dispose()
      player = null
    }

    // Keep the CPU and Wi-Fi radio awake while the screen is off so the drift loop and
    // clock pings keep running. Idempotent; paired with releaseSyncLocks (and OnDestroy).
    Function("acquireSyncLocks") {
      val context = appContext.reactContext ?: return@Function
      if (wakeLock?.isHeld != true) {
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "swarm:sync").apply {
          setReferenceCounted(false)
          acquire()
        }
      }
      if (wifiLock?.isHeld != true) {
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        // minSdk is 29, so the low-latency mode is always available.
        wifiLock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "swarm:sync").apply {
          setReferenceCounted(false)
          acquire()
        }
      }
    }

    // True when the user has exempted the app from battery optimization (Doze / app standby).
    Function("isIgnoringBatteryOptimizations") {
      val context = appContext.reactContext ?: return@Function false
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      power.isIgnoringBatteryOptimizations(context.packageName)
    }

    Function("releaseSyncLocks") {
      releaseLocks()
    }

    OnDestroy {
      player?.dispose()
      mic?.stop()
      ble?.scanStop()
      ble?.advertiseStop()
      lan?.browseStop()
      lan?.advertiseStop()
      releaseLocks()
    }

    // Android has no public per-route output latency API; the player reports a buffer-depth estimate and calibration measures the real value.
    Function("getOutputLatencyMs") {
      val latencyMs: Double? = null
      latencyMs
    }

    // Current audio outputs, e.g. built-in speaker or a Bluetooth A2DP device.
    Function("getRouteInfo") { routeMap() }
  }
}
