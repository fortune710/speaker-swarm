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

## Bluetooth detection

`transport::Transport` says how a device is connected; the UI gets it as `transport`
next to the `bluetooth` flag. The OS answer is used, and the device name is only a
fallback when the OS gives none:

- **macOS**: CoreAudio `kAudioDevicePropertyTransportType` (`blue` / `blea`).
- **Windows**: the endpoint's `PKEY_Device_EnumeratorName` (`BTHENUM`, `BTHLE`,
  `BTHHFENUM`, ...).
- **Linux**: `pactl list sinks`; `device.bus = "bluetooth"`, else a `bluez` sink name.
  cpal's ALSA backend lists ALSA names (`pulse`, `default`, ...), which usually do
  not match a sink name, so on Linux the name hint still decides most of the time.

## Format fallback

A stream opens at the engine's 48 kHz stereo if the device offers it. Otherwise the
backend opens the closest supported 32-bit float config (nearest rate first, then
stereo, then mono, then other channel counts) and `format::FormatAdapter` converts
channels (stereo to mono averages, mono or stereo to N) and rate (linear
interpolation, `resampler::Resampler`). Devices that offer only integer formats fail
with a clear error.

## Drift correction

Each endpoint is held at a 100 ms device queue (or its whole delay if shorter). On the
first frame the engine writes that much silence and takes it off the delay line, so
sound plays at the same time as before. Every `feed`, the engine reads
`OutputStream::queued_frames()`, runs a `DriftController` (at most 500 ppm) and sets the
ratio of a per-endpoint `Resampler` on what it writes. In simulation (mock devices at
+50 ppm and -50 ppm, 30 compressed minutes) each queue stays within about 7 ms of its
target and the two within 25 ms of each other.

## Not done / not verified

- **Not tested on real Bluetooth hardware, on any OS.** The engine is tested with a
  mock backend; `cpal_backend` compiles and clippy-checks on macOS only.
- The per-OS transport probes (`os_transport`) are not run against real devices. The
  macOS one runs here but was not checked against a Bluetooth device; the Windows one
  only compiles (`cargo check --target x86_64-pc-windows-msvc`); the Linux one only
  parses fixtures of `pactl` output, it was never run against a live PulseAudio or
  PipeWire.
- The format fallback is tested as pure functions. It has not been run against a real
  device that refuses 48 kHz stereo.
- Drift correction is tested against a simulated device clock, not a real device ring:
  `CpalStream::queued_frames` reports the ring depth, but real CoreAudio / WASAPI
  callback timing and Bluetooth stack buffering are untested. Bluetooth stacks can
  buffer on their own beyond what the app sees, which the controller cannot observe.
- Linear interpolation is not band-limited: converting 48 kHz down to a lower device
  rate can alias. Fine for the few-ppm drift ratio, a known quality limit for rate
  fallback.
- Linux builds need ALSA headers (`libasound2-dev`) when the `cpal-backend` feature
  is on. The `rust-core` CI job tests `swarm-output` without the feature.
- Per-speaker delay is set by hand (nudge buttons). **Automatic per-endpoint
  calibration (DEF-227) is not implemented**: it needs the host to play a chirp
  through each speaker and a mic node to report arrival times.
- The 30-minute skew target (<= 25 ms) has only been checked in simulation.
- Output streams are closed when the app exits (`output::stop_all`, on `RunEvent::Exit`).
