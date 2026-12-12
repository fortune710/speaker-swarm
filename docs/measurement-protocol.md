# Measurement protocol (DEF-214)

Local / opt-in telemetry only. **Raw microphone audio must never appear** in
telemetry payloads or exported JSON session reports.

## Collected metrics

| Metric | How measured |
| --- | --- |
| Time to join | `performance.now()` from create/join tap → `room.joined` / `room.created` |
| Time to audio ready | Join unlock → first decoded `asset.ready` |
| Calibration duration | `calib.prepare` → `calib.done` / stable layout |
| Localization error | Optional tape-measured ground truth vs solver positions (manual field entry) |
| Inter-device skew | Clock sync residual + scheduler offset after latency compensation |
| Throw latency | Gesture pointer-up → `throw.intent` send (instrumented); p95 target ≤80 ms |
| Surround session | Host toggle on duration + glitch counter from spatial frame validation |

## Pass / fail (PRD §9)

- Join < 15 s
- Position error ≤ 0.5 m
- Skew ≤ 15 ms (≤ 25 ms Bluetooth after compensation)
- Throw ≤ 80 ms
- Surround soak ≥ 30 min with 0 glitches

## Export

Host UI → **Metrics** → **Export JSON**. The export runs
`assertNoRawAudio()` before download.

## Field localization protocol (placeholder)

1. Place ≥4 devices at taped (x, y) marks in a ≤10 m × 10 m room.
2. Run calibration; export layout.
3. Enter ground-truth coordinates into the metrics overlay notes / report.
4. Record median Euclidean error vs tape measure.
