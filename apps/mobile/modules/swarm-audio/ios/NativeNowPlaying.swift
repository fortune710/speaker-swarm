import MediaPlayer
import UIKit

/// Apple Music's now-playing through the system music player. It sees only what the Music app is
/// playing (like the desktop's macOS two-player limit); Spotify is read through its Web API in JS.
/// Artwork is sent as a small JPEG data URL, same limits as the desktop (<= 300 KB).
enum NativeNowPlaying {
  private static let maxArtworkBytes = 200_000

  static var granted: Bool { MPMediaLibrary.authorizationStatus() == .authorized }

  /// First call asks; once the user has answered, the only way to change it is Settings.
  static func requestOrOpenSettings() {
    if MPMediaLibrary.authorizationStatus() == .notDetermined {
      MPMediaLibrary.requestAuthorization { _ in }
      return
    }
    DispatchQueue.main.async {
      if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }
  }

  static func current() -> [String: Any]? {
    guard granted else { return nil }
    return onMain {
      let p = MPMusicPlayerController.systemMusicPlayer
      guard let item = p.nowPlayingItem else { return nil }
      let title = item.title ?? ""
      let artist = item.artist ?? ""
      if title.isEmpty && artist.isEmpty { return nil }
      return [
        "title": title,
        "artist": artist,
        "album": item.albumTitle ?? "",
        "artwork": artwork(item) as Any,
        "playing": p.playbackState == .playing,
        "sourceApp": "Apple Music",
      ]
    }
  }

  static func control(_ name: String) -> Bool {
    guard granted else { return false }
    return onMain {
      let p = MPMusicPlayerController.systemMusicPlayer
      switch name {
      case "playPause":
        if p.playbackState == .playing { p.pause() } else { p.play() }
      case "next": p.skipToNextItem()
      case "previous": p.skipToPreviousItem()
      default: return false
      }
      return true
    }
  }

  private static func artwork(_ item: MPMediaItem) -> String? {
    guard let img = item.artwork?.image(at: CGSize(width: 256, height: 256)) else { return nil }
    var q: CGFloat = 0.8
    while q >= 0.3 {
      if let d = img.jpegData(compressionQuality: q), d.count <= maxArtworkBytes {
        return "data:image/jpeg;base64," + d.base64EncodedString()
      }
      q -= 0.2
    }
    return nil
  }

  private static func onMain<T>(_ f: () -> T) -> T {
    Thread.isMainThread ? f() : DispatchQueue.main.sync(execute: f)
  }
}
