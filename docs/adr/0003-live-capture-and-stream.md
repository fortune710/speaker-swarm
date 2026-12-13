# ADR 0003: Live capture and stream

Status: accepted (design); real OS bindings pending.

## Decisions

1. **Transport:** binary frames over the existing WebSocket relay. WebRTC data
   channels may replace it later behind the same frame interface; the jitter
   buffer is transport-agnostic.
2. **Codec:** Opus 20 ms frames from native capture (pure-Rust `opus-pure`, chosen
   over libopus bindings because it needs no cmake/pkg-config on three CI OSes;
   interop with Chrome's libopus decoder checked by hand), 16-bit PCM from browser-tab hosts
   (`codec` is in `stream.start`). The buffer treats payloads as opaque and asks
   the decoder to `conceal()`.
3. **Timing:** time-based playout. Frame *n* plays at `captureHostMs + D`, D a
   single shared delay (default 250 ms, 150–500 ms). Rejected: per-node
   "buffer N frames" playout, which lets nodes drift apart under different jitter.
4. **Where code lives:** jitter buffer and playout in TypeScript (nodes are web);
   capture in Rust (`swarm-capture`, desktop host only).
5. **Testability:** each OS adapter is generic over a small `*Api` trait
   (`MacApi`, `WinApi`, `LinuxApi`). Logic is tested with mocks on every CI OS;
   the FFI implementors are thin and validated on hardware.
6. **Capture-side latency** = device buffering + resampler delay, budget ≤30 ms.
   The 20 ms framing is accounted separately in the stream budget.

## macOS 13 fallback (required by DEF-218)

| Option | Pros | Cons |
|---|---|---|
| **ScreenCaptureKit audio (chosen first)** | No driver install; ships with the OS (13+) | Reuses the *Screen Recording* permission (alarming prompt); cannot exclude our own process as cleanly |
| BlackHole virtual device | Works on all versions; no special permission | User must install a driver and route output through it; no self-exclusion; can't be bundled silently |
| Do nothing on 13 | Simplest | Violates the acceptance criterion |

Strategy selection (`mac::choose_strategy`): ≥14.2 Process Tap; 13.0–14.1
ScreenCaptureKit; no SCK but a driver installed → BlackHole; otherwise an
actionable error naming BlackHole. macOS <13 is unsupported.
**This is a design choice validated only by mocks; it needs a macOS 13 machine.**

## Linux backend: `pactl`/`parec`, not libpipewire

Both PipeWire (through `pipewire-pulse`) and PulseAudio speak the PulseAudio
protocol, so subprocesses cover both with no native linking and one code path.
Cost: ≈1 s device-change detection and a runtime dependency on `pulseaudio-utils`.
Native libpipewire bindings remain an option if that proves too coarse.

## Consequences

* Windows loopback delivers no packets when nothing plays; the session
  synthesizes silence so a quiet endpoint is not mistaken for an outage.
* Own-process exclusion on Windows needs build ≥19041 (10 2004); earlier builds
  report the limitation.
* Exclusive-mode endpoints cannot be captured; the error says how to fix it.
