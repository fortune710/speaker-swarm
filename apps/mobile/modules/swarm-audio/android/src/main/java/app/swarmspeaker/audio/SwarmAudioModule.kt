package app.swarmspeaker.audio

import android.content.Context
import android.media.AudioDeviceInfo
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

    Events("routeChanged", "micChunk", "captureFrame", "nowPlayingChanged", "engineError", "playerStatus")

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
      releaseLocks()
    }

    // Android has no public per-route output latency API; P3-05 measures it through Oboe.
    Function("getOutputLatencyMs") {
      val latencyMs: Double? = null
      latencyMs
    }

    // Current audio outputs, e.g. built-in speaker or a Bluetooth A2DP device.
    Function("getRouteInfo") {
      val outputs = audioManager
        ?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        ?.map { device: AudioDeviceInfo ->
          mapOf("name" to device.productName.toString(), "type" to device.type.toString())
        }
        ?: emptyList()
      mapOf("platform" to "android", "outputs" to outputs)
    }
  }
}
