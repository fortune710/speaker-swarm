package app.swarmspeaker.audio

import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.util.Base64
import java.io.ByteArrayOutputStream

/** Exists so the user can grant Notification Access, which lets us read other apps' media sessions. */
class NowPlayingListener : NotificationListenerService()

/** Same shape and limits as the desktop `swarm-nowplaying`: 256 px, at most 300 KB, https only. */
object NowPlayingReader {
  private const val MAX_BYTES = 300_000
  private const val MAX_DIM = 256

  fun hasAccess(context: Context): Boolean =
    Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners")
      ?.contains(context.packageName) == true

  private fun controllers(context: Context): List<MediaController> {
    val mgr = context.getSystemService(Context.MEDIA_SESSION_SERVICE) as MediaSessionManager
    return try {
      mgr.getActiveSessions(ComponentName(context, NowPlayingListener::class.java))
    } catch (_: SecurityException) {
      emptyList()
    }
  }

  /** Prefer a session that is playing; otherwise keep showing the last one that is paused. */
  private fun pick(context: Context): MediaController? {
    val all = controllers(context)
    return all.firstOrNull { it.playbackState?.state == PlaybackState.STATE_PLAYING } ?: all.firstOrNull()
  }

  fun current(context: Context): Map<String, Any?>? {
    val c = pick(context) ?: return null
    val m = c.metadata ?: return null
    val title = m.getString(MediaMetadata.METADATA_KEY_TITLE) ?: ""
    val artist = m.getString(MediaMetadata.METADATA_KEY_ARTIST) ?: ""
    if (title.isBlank() && artist.isBlank()) return null
    val app = try {
      context.packageManager.getApplicationLabel(context.packageManager.getApplicationInfo(c.packageName, 0)).toString()
    } catch (_: Exception) {
      null
    }
    return mapOf(
      "title" to title,
      "artist" to artist,
      "album" to (m.getString(MediaMetadata.METADATA_KEY_ALBUM) ?: ""),
      "artwork" to artwork(m),
      "playing" to (c.playbackState?.state == PlaybackState.STATE_PLAYING),
      "sourceApp" to app,
    )
  }

  fun control(context: Context, name: String): Boolean {
    val t = pick(context)?.transportControls ?: return false
    when (name) {
      "playPause" -> {
        val playing = pick(context)?.playbackState?.state == PlaybackState.STATE_PLAYING
        if (playing) t.pause() else t.play()
      }
      "next" -> t.skipToNext()
      "previous" -> t.skipToPrevious()
      else -> return false
    }
    return true
  }

  private fun artwork(m: MediaMetadata): String? {
    m.getString(MediaMetadata.METADATA_KEY_ART_URI)?.takeIf { it.startsWith("https://") }?.let { return it }
    val bmp = m.getBitmap(MediaMetadata.METADATA_KEY_ART) ?: m.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART) ?: return null
    val scale = minOf(1f, MAX_DIM.toFloat() / maxOf(bmp.width, bmp.height))
    val scaled = Bitmap.createScaledBitmap(bmp, (bmp.width * scale).toInt().coerceAtLeast(1), (bmp.height * scale).toInt().coerceAtLeast(1), true)
    var quality = 85
    while (quality >= 40) {
      val out = ByteArrayOutputStream()
      scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
      if (out.size() <= MAX_BYTES * 3 / 4) {
        return "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
      }
      quality -= 15
    }
    return null
  }
}
