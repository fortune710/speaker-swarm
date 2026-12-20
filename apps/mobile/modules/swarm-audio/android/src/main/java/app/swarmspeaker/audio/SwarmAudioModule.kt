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
  private var capturePromise: expo.modules.kotlin.Promise? = null

  private fun ensureLan(): NativeLan? {
    val context = appContext.reactContext ?: return null
    return lan ?: NativeLan(
      context,
      { r -> sendEvent("lanFound", r) },
      { n -> sendEvent("lanLost", mapOf("fullname" to n)) },
    ).also { lan = it }
  }

  private var bleLink: NativeBleLink? = null

  private fun ensureBleLink(): NativeBleLink? {
    val context = appContext.reactContext ?: return null
    return bleLink ?: NativeBleLink(
      context,
      { sendEvent("bleLinkOpen", emptyMap<String, Any>()) },
      { d -> sendEvent("bleLinkData", mapOf("data" to android.util.Base64.encodeToString(d, android.util.Base64.NO_WRAP))) },
      { r -> sendEvent("bleLinkClose", if (r == null) emptyMap<String, Any>() else mapOf("reason" to r)) },
    ).also { bleLink = it }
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

    Events("routeChanged", "micChunk", "captureFrame", "nowPlayingChanged", "engineError", "playerStatus", "bleSighting", "bleLinkOpen", "bleLinkData", "bleLinkClose", "lanFound", "lanLost", "captureData", "captureState", "captureWarning", "captureError")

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

    // System audio capture (P3-11): MediaProjection consent, then a foreground service captures.
    Function("captureSupported") { android.os.Build.VERSION.SDK_INT >= 29 }
    Function("captureNowMs") { android.os.SystemClock.elapsedRealtimeNanos() / 1e6 }
    AsyncFunction("captureStart") { promise: expo.modules.kotlin.Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("ERR_NO_ACTIVITY", "No foreground activity to ask for screen capture", null)
        return@AsyncFunction
      }
      CaptureBridge.onFrame = { data, t -> sendEvent("captureData", mapOf("data" to data, "hostTimeMs" to t)) }
      CaptureBridge.onState = { s -> sendEvent("captureState", mapOf("state" to s)) }
      CaptureBridge.onWarning = { m -> sendEvent("captureWarning", mapOf("message" to m)) }
      CaptureBridge.onError = { m -> sendEvent("captureError", mapOf("message" to m)) }
      capturePromise = promise
      val mgr = activity.getSystemService(android.content.Context.MEDIA_PROJECTION_SERVICE) as android.media.projection.MediaProjectionManager
      activity.startActivityForResult(mgr.createScreenCaptureIntent(), CAPTURE_REQUEST)
    }
    OnActivityResult { activity, payload ->
      if (payload.requestCode != CAPTURE_REQUEST) return@OnActivityResult
      val promise = capturePromise ?: return@OnActivityResult
      capturePromise = null
      val data = payload.data
      if (payload.resultCode != android.app.Activity.RESULT_OK || data == null) {
        promise.reject("ERR_CAPTURE_DENIED", "User denied screen capture", null)
        return@OnActivityResult
      }
      val svc = android.content.Intent(activity, CaptureService::class.java)
        .putExtra(CaptureService.EXTRA_RESULT_CODE, payload.resultCode)
        .putExtra(CaptureService.EXTRA_DATA, data)
      activity.startForegroundService(svc)
      promise.resolve(null)
    }
    AsyncFunction("captureStop") {
      val context = appContext.reactContext ?: return@AsyncFunction
      context.startService(android.content.Intent(context, CaptureService::class.java).setAction(CaptureService.ACTION_STOP))
    }

    // Now-playing (P3-11): other apps' media sessions via Notification Access.
    Function("nowPlayingAccessGranted") { appContext.reactContext?.let { NowPlayingReader.hasAccess(it) } ?: false }
    Function("nowPlayingOpenAccessSettings") {
      appContext.currentActivity?.startActivity(android.content.Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS"))
    }
    AsyncFunction("nowPlayingCurrent") { appContext.reactContext?.let { NowPlayingReader.current(it) } }
    AsyncFunction("nowPlayingControl") { control: String -> appContext.reactContext?.let { NowPlayingReader.control(it, control) } ?: false }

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
    Function("bleLinkOpen") { code: String -> ensureBleLink()?.open(code) }
    Function("bleLinkWrite") { b64: String -> bleLink?.write(android.util.Base64.decode(b64, android.util.Base64.DEFAULT)) }
    Function("bleLinkClose") { bleLink?.close() }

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

  companion object {
    private const val CAPTURE_REQUEST = 7311
  }
}
