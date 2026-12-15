# Native multi-speaker output (DEF-225 / DEF-226)

The desktop app can play the system audio it captures to several outputs at once,
each with its own delay, so Bluetooth speakers (which sound 100-250 ms late, by a
different amount each) can be lined up.

## How it works

- `crates/swarm-output` holds the platform-neutral logic, tested on every CI OS:
  `DelayLine` (per-speaker delay), `schedule` (frame plays at
  `captureHostMs + D - offset`), `DriftController` (stretches/squeezes a stream by
  at most 500 ppm to hold its buffer level) and `Engine` (one stream per endpoint).
- `cpal_backend` (feature `cpal-backend`, on in the desktop shell) opens real
  WASAPI / CoreAudio / ALSA-Pulse streams, one thread per endpoint.
- `src-tauri/src/capture.rs` taps every captured frame into the engine in-process.
- Commands: `output_list_endpoints`, `output_start`, `output_stop`,
  `output_set_offset`; event `output://endpoint` (`lost` / `back` / `failed`).

## Decisions

- **macOS uses one stream per speaker, not a CoreAudio Aggregate/Multi-Output
  device.** An aggregate bundles speakers into one output and cannot delay one
  relative to another, which calibration needs. DEF-225's wording should be updated.
- First pass plays **live system audio only**. Uploaded tracks and demo packs keep
  playing through the host's normal output.

## Not done / not verified

- **Not tested on real Bluetooth hardware, on any OS.** The engine is tested with a
  mock backend; `cpal_backend` compiles and clippy-checks on macOS only.
- Bluetooth detection is a **name hint** (`bluez`, `bluetooth`, `a2dp`). The reliable
  signals (CoreAudio transport type, Windows endpoint enumerator, BlueZ sinks) are
  not wired in yet, so some Bluetooth speakers are listed without the badge.
- The drift controller is not yet driven by real device buffer levels: `CpalStream`
  does not report its queue depth, so drift is only verified in simulation.
- Streams are opened at 48 kHz stereo; a device that refuses that format returns an
  error instead of being resampled.
- Linux builds need ALSA headers (`libasound2-dev`) when the `cpal-backend` feature
  is on. The `rust-core` CI job tests `swarm-output` without the feature.
- Per-speaker delay is set by hand (nudge buttons). **Automatic per-endpoint
  calibration (DEF-227) is not implemented**: it needs the host to play a chirp
  through each speaker and a mic node to report arrival times.
- The 30-minute skew target (<= 25 ms) has only been checked in simulation.
