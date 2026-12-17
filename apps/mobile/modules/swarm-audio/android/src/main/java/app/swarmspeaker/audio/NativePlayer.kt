package app.swarmspeaker.audio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.PlaybackParams
import java.io.ByteArrayOutputStream

/**
 * Low-latency player on AudioTrack (PERFORMANCE_MODE_LOW_LATENCY, which takes the AAudio
 * fast path on API 26+; minSdk is 29). The file is decoded once to PCM16 and streamed from
 * memory, so seeks are exact and sample-accurate. No NDK or CMake involved.
 */
class NativePlayer(private val onStatus: (Map<String, Any?>) -> Unit) {
  @Volatile private var pcm: ByteArray = ByteArray(0)
  private var sampleRate = 48_000
  private var channels = 2
  private var track: AudioTrack? = null
  private var writer: Thread? = null
  @Volatile private var playing = false
  @Volatile private var cursorBytes = 0
  @Volatile private var baseFrames = 0L
  @Volatile private var finished = false
  @Volatile private var generation = 0
  private var liveTrack: AudioTrack? = null

  private val bytesPerFrame get() = 2 * channels

  fun load(url: String) {
    stopWriter()
    decode(url)
    cursorBytes = 0
    baseFrames = 0
    finished = false
    rebuildTrack()
    emit()
  }

  fun play() {
    if (track == null) return
    playing = true
    track?.play()
    startWriter()
    emit()
  }

  fun pause() {
    playing = false
    track?.pause()
    emit()
  }

  fun seek(ms: Double) {
    val frame = (ms / 1000.0 * sampleRate).toLong().coerceIn(0, pcm.size.toLong() / bytesPerFrame)
    val wasPlaying = playing
    stopWriter()
    cursorBytes = (frame * bytesPerFrame).toInt()
    baseFrames = frame
    finished = false
    rebuildTrack()
    if (wasPlaying) play() else emit()
  }

  fun setRate(rate: Float) {
    val t = track ?: return
    try {
      t.playbackParams = PlaybackParams().setSpeed(rate).setPitch(1f)
    } catch (_: IllegalArgumentException) {
    }
  }

  fun positionMs(): Double {
    val t = track ?: return 0.0
    val played = baseFrames + t.playbackHeadPosition.toLong()
    return played.toDouble() / sampleRate * 1000.0
  }

  fun durationMs(): Double = pcm.size.toDouble() / bytesPerFrame / sampleRate * 1000.0

  /** Buffer-depth estimate. The acoustic measurement (P1-12) is the source of truth. */
  fun latencyMs(): Double? = track?.let { it.bufferSizeInFrames.toDouble() / sampleRate * 1000.0 }

  fun underruns(): Int = (track?.underrunCount ?: 0) + (liveTrack?.underrunCount ?: 0)

  /** Interleaved PCM16 48 kHz stereo frame for live playout. */
  fun pushPcm(bytes: ByteArray) {
    val t = liveTrack ?: buildTrack(48_000, 2).also {
      liveTrack = it
      it.play()
    }
    t.write(bytes, 0, bytes.size, AudioTrack.WRITE_NON_BLOCKING)
  }

  fun dispose() {
    stopWriter()
    track?.release()
    liveTrack?.release()
    track = null
    liveTrack = null
  }

  private fun rebuildTrack() {
    track?.release()
    track = buildTrack(sampleRate, channels)
  }

  private fun buildTrack(rate: Int, ch: Int): AudioTrack {
    val mask = if (ch == 1) AudioFormat.CHANNEL_OUT_MONO else AudioFormat.CHANNEL_OUT_STEREO
    val min = AudioTrack.getMinBufferSize(rate, mask, AudioFormat.ENCODING_PCM_16BIT)
    return AudioTrack.Builder()
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
          .build(),
      )
      .setAudioFormat(
        AudioFormat.Builder()
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .setSampleRate(rate)
          .setChannelMask(mask)
          .build(),
      )
      .setBufferSizeInBytes(min * 2)
      .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
      .setTransferMode(AudioTrack.MODE_STREAM)
      .build()
  }

  private fun startWriter() {
    if (writer?.isAlive == true) return
    val gen = ++generation
    writer = Thread {
      val chunk = 4096 * bytesPerFrame / 2
      while (playing && gen == generation) {
        val t = track ?: break
        if (cursorBytes >= pcm.size) {
          // Let the buffered tail drain, then report the end once.
          if (!finished) {
            finished = true
            emit(didJustFinish = true)
          }
          break
        }
        val n = minOf(chunk, pcm.size - cursorBytes)
        val written = t.write(pcm, cursorBytes, n, AudioTrack.WRITE_BLOCKING)
        if (written > 0) cursorBytes += written else break
      }
    }.also {
      it.name = "swarm-audio-writer"
      it.priority = Thread.MAX_PRIORITY
      it.start()
    }
  }

  private fun stopWriter() {
    playing = false
    generation++
    writer?.join(200)
    writer = null
  }

  private fun decode(url: String) {
    val extractor = MediaExtractor()
    extractor.setDataSource(url.removePrefix("file://"))
    val index = (0 until extractor.trackCount).first {
      extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
    }
    extractor.selectTrack(index)
    val format = extractor.getTrackFormat(index)
    sampleRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
    channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
    val codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
    codec.configure(format, null, null, 0)
    codec.start()
    val out = ByteArrayOutputStream()
    val info = MediaCodec.BufferInfo()
    var inputDone = false
    var outputDone = false
    while (!outputDone) {
      if (!inputDone) {
        val i = codec.dequeueInputBuffer(10_000)
        if (i >= 0) {
          val buf = codec.getInputBuffer(i)!!
          val size = extractor.readSampleData(buf, 0)
          if (size < 0) {
            codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            inputDone = true
          } else {
            codec.queueInputBuffer(i, 0, size, extractor.sampleTime, 0)
            extractor.advance()
          }
        }
      }
      val o = codec.dequeueOutputBuffer(info, 10_000)
      if (o >= 0) {
        val buf = codec.getOutputBuffer(o)!!
        val bytes = ByteArray(info.size)
        buf.get(bytes)
        out.write(bytes)
        codec.releaseOutputBuffer(o, false)
        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
      }
    }
    codec.stop()
    codec.release()
    extractor.release()
    pcm = out.toByteArray()
  }

  private fun emit(didJustFinish: Boolean = false) {
    onStatus(
      mapOf(
        "playing" to (playing && !finished),
        "isLoaded" to (pcm.isNotEmpty()),
        "isBuffering" to false,
        "positionMs" to positionMs(),
        "durationMs" to durationMs(),
        "didJustFinish" to didJustFinish,
        "underruns" to underruns(),
      ),
    )
  }
}
