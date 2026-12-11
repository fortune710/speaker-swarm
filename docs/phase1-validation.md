# Phase 1 validation (DEF-215)

## Automated harness

```bash
bun run test:phase1
```

Runs:

1. Solver simulation (≥100 randomized rooms, 3–15 devices)
2. Spatial mixer 30-device @ 60 Hz budget (<2 ms/frame)
3. Accelerated 30-minute Dynamic Surround soak (floor guard, zero glitches)
4. PRD §9 metrics evaluation (no raw mic audio)
5. 30-device scale smoke (mixer headroom)

Also:

```bash
bun run test:load    # 30-client signaling load
bun run test:clock   # ≥10-client clock sync harness
```

## Cross-browser matrix (template)

| Browser / OS | Join | Calibrate | Play | Surround | Throw | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Safari iOS | ☐ | ☐ | ☐ | ☐ | ☐ | Wake Lock / AudioContext gesture |
| Safari macOS | ☐ | ☐ | ☐ | ☐ | ☐ | FLAC decode may need WAV fallback |
| Chrome Android | ☐ | ☐ | ☐ | ☐ | ☐ | |
| Chrome Windows | ☐ | ☐ | ☐ | ☐ | ☐ | |
| Chrome macOS | ☐ | ☐ | ☐ | ☐ | ☐ | |
| Chrome Linux | ☐ | ☐ | ☐ | ☐ | ☐ | CI / automated |
| Edge Windows | ☐ | ☐ | ☐ | ☐ | ☐ | |
| Firefox | ☐ | ☐ | ☐ | ☐ | ☐ | |

Automated unit/integration results fill Linux/Chrome-equivalent paths via
`bun run ci` + `bun run test:phase1`. Physical device cells remain manual QA.

## Real-device QA checklist

- [ ] iPhone (Safari): join, calibrate, play, surround toggle ≤2 taps, throw
- [ ] Android phone (Chrome): same
- [ ] iPad: map usable, drag layout
- [ ] Laptop host: upload MP3/WAV/FLAC ≤50 MB without UI freeze
- [ ] Bluetooth speaker bridge: latency calibration shows higher offset; skew ≤25 ms after compensation
- [ ] Kill/lock one node mid-playback: no gap on others; energy redistributes ≤1 s
- [ ] Rejoin fades back without restarting transport

## Go / no-go for Phase 2

| Gate | Status |
| --- | --- |
| `bun run ci` green | ☐ |
| `bun run test:phase1` green | ☐ |
| Solver median error ≤0.5 m in sim | ☐ |
| Mixer <2 ms/frame @ 30 devices | ☐ |
| Surround soak 30 min accelerated | ☐ |
| Manual matrix: ≥ Safari iOS + Chrome Android + one desktop | ☐ |
| No raw mic audio in telemetry exports | ☐ |

**Decision:** go / no-go ________________  Date ________  Owner ________
