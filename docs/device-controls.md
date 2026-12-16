# Per-device controls and quick calibration (DEF-230 / DEF-231)

## Controls on each speaker row (host only)

- **Mute / Solo.** Mute wins over solo; a solo silences everyone else. Held by the server
  (`RoomDurableState.devices`, `soloNodeIds`) and broadcast as `device.state`, so it works with
  surround off. Web nodes apply it in `DeviceMixer`; Bluetooth speakers the desktop app drives
  get the same gate through `output_set_mix` (`NativeMixSync` -> Rust `MixStage`, 20 ms ramps).
- **Rename** and **speaker type** (phone, tablet, laptop, Bluetooth speaker). Type is guessed from
  the user agent at join (`guessSpeakerType`) and decides who carries the bass in Smart Zone Split.
- **Match volumes.** Calibration chirps already give each listener a loudness (`levelDb`, a
  scalar). `computeLevelGains` corrects for distance (20 log10 d), then turns louder speakers down
  toward the quietest, never up, by at most 18 dB. Needs a calibration first.

## Quick re-calibration of one device

`calib.single { nodeId }` (host only). The server picks up to three connected, placed speakers
(best placed, then spread out) as listeners and sends `calib.prepare` / `calib.start` only to them
and to the new device, which chirps twice (about 1.4 s in all). `placeDevice` solves its position
from the listeners' distances (Huber-weighted Gauss-Newton; two listeners are enough, the side
nearer the room's middle wins). Only that speaker's entry changes; everyone else keeps their exact
position and music keeps playing. The host UI offers it as a "New device - calibrate?" toast when
someone joins a calibrated room, and as "Re-calibrate" on a speaker row.

## Not covered

The offline LAN relay has no surround engine, so none of this applies there. Hand-off spotlight and
energy analysis are server/web only (the Rust core mirrors the presets, not the spotlight).
