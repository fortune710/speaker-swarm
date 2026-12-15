package app.swarmspeaker.audio

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Native audio bridge. This is the scaffold P3-04 (foreground service), P3-05 (Oboe/AAudio
 * playback), P3-06 (unprocessed mic) and P3-07 (Bluetooth routes) build on.
 */
class SwarmAudioModule : Module() {
  private val audioManager: AudioManager?
    get() = appContext.reactContext?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

  override fun definition() = ModuleDefinition {
    Name("SwarmAudio")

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
