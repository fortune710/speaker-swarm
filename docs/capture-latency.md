# Capture-side latency (≤30 ms target)

Definition: time from audio being rendered by the OS to samples being handed to
the packetizer = **device buffering + resampler delay**. Framing (20 ms) and
network are budgeted in the stream, not here. `swarm-capture::latency` asserts
the budget from a backend's reported figures.

| OS | API | Measured | Method |
|---|---|---|---|
| macOS 14.2+ | Process Tap | _not measured_ | |
| macOS 13 | ScreenCaptureKit | _not measured_ | |
| Windows 10/11 | WASAPI loopback | _not measured_ | |
| Linux | PipeWire / PulseAudio | _not measured_ | |

These numbers require hardware (loopback cable or an audio analyser capturing a
click track alongside the captured stream). Until filled in, the ≤30 ms
criterion is **unverified**. See `docs/capture-acceptance.md`.
