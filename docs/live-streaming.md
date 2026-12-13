# Live audio streaming (DEF-221 / DEF-222)

Live sources (desktop system audio, or a browser tab) are streamed to every
node and played in sync. This is separate from file playback, which schedules a
fully decoded buffer.

## How it works

1. The **host** captures audio as 48 kHz stereo, cuts it into 20 ms frames and
   stamps each with the host-clock time it was captured (derived from the sample
   index, so spacing is exact regardless of OS callback jitter).
2. Frames travel as binary WebSocket messages through the room relay
   (26-byte header + payload; see `packages/core/src/stream/FramePacket.ts`).
   `stream.start/stop/config` (host only) and `stream.stats` (node → host) are JSON control messages.
3. Every **node** feeds frames to a `LiveJitterBuffer` and plays frame *n* at
   `captureHostMs + playoutDelay` on the shared clock. All nodes use the same
   delay, so they stay in sync with each other, whatever each node's network does.

Web nodes need no install: the player is an `AudioWorklet`
(`apps/web/src/audio/worklets/livePlayout.worklet.ts`) and resamples to the
device's AudioContext rate if it is not 48 kHz.

## Playout delay (the one knob)

| | |
|---|---|
| Default | **250 ms** |
| Range | 150–500 ms |
| Where | Host → Settings → Live audio → "Playout delay" (shown in ms) |

Higher is steadier on poor networks; lower is closer to live. Each node reports
the delay its jitter estimate needs (`stream.stats`); the host **raises** the
delay if any node needs more, and never lowers it automatically. The buffer
estimates jitter as p99 transit + 40 ms margin, rises immediately and shrinks
only after 10 s of calm (one 20 ms step per second), so one outage does not
permanently inflate latency.

**Video:** audio is delayed by the playout delay. For lip-sync with video on the
host's own screen, delay the video by the same amount or keep the delay low
(150 ms) and accept less jitter headroom.

## When the network breaks

| Situation | Behaviour |
|---|---|
| ≤3 frames (60 ms) missing | Concealed by repeating the last frame with decay; stays `playing`. |
| Longer outage | 10 ms fade-out → silence, state `rebuffering`, stale backlog dropped (never played late), then a 10 ms fade-in rejoining *exactly* on the shared timeline. `buffering`/`recovered` events drive UI. |
| Node tab suspended | Treated as an outage; resyncs on resume. |
| Burst arrives at once | Frames past their window are dropped; queue bounded at 200 frames. |
| Host clock step / restart (>100 ms stamp jump) | Resync, no glitch beyond the fade. |
| Delay changed live | Clean hop (fade-out, silence while the playhead catches up, fade-in) rather than a pitch-shifting stretch. |
| Duplicate / reordered / seq wraparound | Deduplicated, reordered, wraps at u32. |
| Host silence (muted source) | Silence frames keep the timeline moving; not mistaken for an outage. |

Drift is trimmed by the existing `SlewController` (rate within ±0.1%), with a
hard resync at ≥40 ms error.

## Sources

* **Desktop system audio** — `swarm-capture` (Rust). See `docs/capture-latency.md`
  and ADR 0003. macOS 14.2+ Process Tap; macOS 13 ScreenCaptureKit (BlackHole
  as documented alternative); Windows WASAPI loopback; Linux PipeWire with a
  PulseAudio fallback.
* **Browser tab** (Chrome/Edge host) — `getDisplayMedia` audio. The option is
  hidden with an explanation in Safari, Firefox and phones. Stopping sharing
  (browser bar or closing the tab) ends the stream and sends `stream.stop`.
  Share a single tab: sharing a window/screen can include our own playback and
  the UI warns about feedback.

## Status of the implementation

Implemented and tested in CI: wire format, jitter buffer, playout core,
server relay (with backpressure), capture pipeline logic, per-OS adapter *logic*
over mockable OS APIs, tab-capture lifecycle, host controller.

**Not implemented yet:** the real OS bindings (CoreAudio/ScreenCaptureKit,
WASAPI COM, libpipewire/libpulse), the Opus codec (streams use 16-bit PCM
today; `codec: "opus"` is reserved in the protocol), and the Tauri commands
that expose native capture to the UI. Real-hardware acceptance is in
`docs/capture-acceptance.md`.
