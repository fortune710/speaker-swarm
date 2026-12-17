package app.swarmspeaker.audio

import android.content.Context
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.SystemClock

/**
 * Raw microphone for chirp calibration only. Prefers `AudioSource.UNPROCESSED` (no AEC, noise
 * suppression or AGC); falls back to `VOICE_RECOGNITION` and reports `constraintsHonored = false`.
 * Samples are streamed to JS in memory and never written to disk.
 */
class NativeMic(
  private val context: Context,
  private val onChunk: (Map<String, Any>) -> Unit,
) {
  private var record: AudioRecord? = null
  private var thread: Thread? = null
  @Volatile private var running = false

  fun start(): Map<String, Any> {
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val unprocessed = audio.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED) == "true"
    val source = if (unprocessed) MediaRecorder.AudioSource.UNPROCESSED else MediaRecorder.AudioSource.VOICE_RECOGNITION
    val rate = 48_000
    val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT)
    val chunkFrames = 4800
    val rec = AudioRecord(
      source, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT,
      maxOf(min, chunkFrames * 4 * 2),
    )
    check(rec.state == AudioRecord.STATE_INITIALIZED) { "AudioRecord failed to initialise" }
    record = rec
    rec.startRecording()
    running = true
    thread = Thread {
      val buf = FloatArray(chunkFrames)
      while (running) {
        val n = rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
        if (n <= 0) break
        // Time of the first sample of this chunk: now minus the chunk duration.
        val endMs = SystemClock.elapsedRealtimeNanos() / 1e6
        val startMs = endMs - n * 1000.0 / rate
        onChunk(mapOf("samples" to buf.take(n), "hostTimeMs" to startMs))
      }
    }.also {
      it.name = "swarm-audio-mic"
      it.priority = Thread.MAX_PRIORITY
      it.start()
    }
    return mapOf("sampleRate" to rate, "constraintsHonored" to unprocessed)
  }

  fun stop() {
    running = false
    thread?.join(300)
    thread = null
    record?.run {
      try { stop() } catch (_: IllegalStateException) {}
      release()
    }
    record = null
  }

  companion object {
    fun nowMs(): Double = SystemClock.elapsedRealtimeNanos() / 1e6
  }
}
