package app.swarmspeaker.audio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.IBinder
import android.os.SystemClock
import android.util.Base64

/** Callbacks into the JS module; set by `SwarmAudioModule` while capture is wanted. */
object CaptureBridge {
  @Volatile var onFrame: ((String, Double) -> Unit)? = null
  @Volatile var onState: ((String) -> Unit)? = null
  @Volatile var onWarning: ((String) -> Unit)? = null
  @Volatile var onError: ((String) -> Unit)? = null
}

/**
 * Captures what other apps play (AudioPlaybackCapture through MediaProjection) as 48 kHz stereo
 * PCM16 in 20 ms frames, like the desktop capture. Apps that opt out of capture are silent.
 * Needs a foreground service of type mediaProjection (Android 14+).
 */
class CaptureService : Service() {
  private var projection: MediaProjection? = null
  private var record: AudioRecord? = null
  private var thread: Thread? = null
  @Volatile private var running = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      shutdown()
      stopSelf()
      return START_NOT_STICKY
    }
    val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, 0) ?: 0
    val data = intent?.getParcelableExtra<Intent>(EXTRA_DATA)
    if (data == null) {
      CaptureBridge.onError?.invoke("Screen capture permission data was missing")
      stopSelf()
      return START_NOT_STICKY
    }
    startForeground(NOTIFICATION_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
    try {
      begin(resultCode, data)
    } catch (e: Exception) {
      CaptureBridge.onError?.invoke(e.message ?: "Could not start capture")
      shutdown()
      stopSelf()
    }
    return START_NOT_STICKY
  }

  private fun begin(resultCode: Int, data: Intent) {
    val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
    val mp = mgr.getMediaProjection(resultCode, data)
    mp.registerCallback(object : MediaProjection.Callback() {
      override fun onStop() {
        // The user revoked it from the system UI: not recoverable by retrying.
        CaptureBridge.onError?.invoke("Screen capture was stopped")
        shutdown()
        stopSelf()
      }
    }, null)
    projection = mp
    val config = AudioPlaybackCaptureConfiguration.Builder(mp)
      .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
      .addMatchingUsage(AudioAttributes.USAGE_GAME)
      .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
      .build()
    val format = AudioFormat.Builder()
      .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
      .setSampleRate(48_000)
      .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
      .build()
    val frameBytes = 960 * 2 * 2 // 20 ms, stereo, 16-bit
    val rec = AudioRecord.Builder()
      .setAudioFormat(format)
      .setAudioPlaybackCaptureConfig(config)
      .setBufferSizeInBytes(frameBytes * 8)
      .build()
    record = rec
    rec.startRecording()
    running = true
    CaptureBridge.onState?.invoke("capturing")
    thread = Thread {
      val buf = ByteArray(frameBytes)
      while (running) {
        var got = 0
        while (got < frameBytes && running) {
          val n = rec.read(buf, got, frameBytes - got)
          if (n <= 0) break
          got += n
        }
        if (got < frameBytes) break
        val startMs = SystemClock.elapsedRealtimeNanos() / 1e6 - 20.0
        CaptureBridge.onFrame?.invoke(Base64.encodeToString(buf, Base64.NO_WRAP), startMs)
      }
    }.also {
      it.name = "swarm-capture"
      it.priority = Thread.MAX_PRIORITY
      it.start()
    }
  }

  private fun shutdown() {
    running = false
    thread?.join(300)
    thread = null
    record?.run {
      try { stop() } catch (_: IllegalStateException) {}
      release()
    }
    record = null
    projection?.stop()
    projection = null
    CaptureBridge.onState?.invoke("idle")
  }

  override fun onDestroy() {
    shutdown()
    super.onDestroy()
  }

  private fun notification(): Notification {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    nm.createNotificationChannel(NotificationChannel(CHANNEL, "Sharing phone audio", NotificationManager.IMPORTANCE_LOW))
    return Notification.Builder(this, CHANNEL)
      .setContentTitle("Swarm Speaker is sharing this phone's audio")
      .setSmallIcon(android.R.drawable.ic_media_play)
      .setOngoing(true)
      .build()
  }

  companion object {
    const val ACTION_STOP = "app.swarmspeaker.audio.STOP_CAPTURE"
    const val EXTRA_RESULT_CODE = "resultCode"
    const val EXTRA_DATA = "data"
    private const val CHANNEL = "swarm-capture"
    private const val NOTIFICATION_ID = 4711
  }
}
