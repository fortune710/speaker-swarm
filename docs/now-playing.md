# Now Playing from the OS (desktop only)

The host page footer shows the title, artist, album and cover of what the computer is
playing, while the host streams system audio. The footer's play/pause, previous and next
buttons control that player (macOS Spotify and Music, Linux MPRIS through `playerctl`, Windows
media session); shuffle, repeat and seeking are not supported there and stay disabled. It is shown
on the host page only, and never sent to the server or to other devices.
It does not depend on how audio travels, so it works on cloud, LAN and Bluetooth rooms alike.

## Backends (`apps/desktop/src-tauri/crates/swarm-nowplaying`)

| OS | Source | Notes |
|---|---|---|
| Windows | System media session (SMTC) | Covers any media app. Type-checked for `x86_64-pc-windows-msvc`; not run on Windows yet. |
| Linux | `playerctl` (MPRIS) | Needs `playerctl` installed; without it nothing is shown. |
| macOS | AppleScript to Spotify and Music | The system-wide MediaRemote framework was restricted for third-party apps in macOS 15.4, so only these two players are read. The first read asks for Automation permission per player. |

The app reads the OS only while the host is on system audio (`nowplaying_set_active`), so
macOS does not ask for permission at launch.

## Behaviour

- Pausing keeps the track in the footer, marked "Paused". Closing the player returns the
  footer to the room's own track.
- Cover art is decoded, shrunk to fit 256 x 256 (aspect kept, never enlarged) and re-encoded
  in Rust, so a large cover still shows. Only PNG and JPEG are accepted; sources over 8 MB or
  4096 px on a side are refused rather than decoded; the result is capped at 300 KB. The last
  result is cached, so the 2 s poll does not redo the work. Remote covers must be `https`. In local-only mode the host's page still loads the cover from the internet; with no
  connection the image fails and the default gradient cover shows.

## Not verified

- Not run against real players on any OS (the parsing, change detection and artwork limits
  are unit-tested; the AppleScript, `playerctl` and SMTC calls are not exercised).
- Covers from Apple Music are not available (AppleScript exposes no URL); Spotify's arrive as `https`.
- Resizing is tested with generated images only, not with real album art.
