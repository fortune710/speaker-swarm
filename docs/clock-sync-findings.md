# Clock Sync Findings

## Reference clock

Per owner decision (DEF-196), the **signaling server's monotonic clock** (`Bun.nanoseconds()` / `process.hrtime.bigint()` converted to ms) is the shared time reference. Hosts sync to it exactly like Speaker Nodes — there is no separate host wall clock.

## Algorithm

- NTP-style `clock.ping` / `clock.pong` with `t0..t3`
- Sliding window of 16–32 samples
- Min-RTT preference + MAD outlier rejection
- Median offset + least-squares ppm drift
- Burst sync on join/reconnect (~200 ms interval for ~4 s), then 5–10 s steady state

## Browser timer clamps

| Browser | `performance.now()` notes |
| --- | --- |
| Chrome | Full µs precision in secure contexts |
| Firefox | May reduce resolution under cross-origin isolation policies |
| Safari | Historically clamped (sometimes to 1 ms); verify on device |

Clamping inflates apparent RTT jitter; the MAD filter discards high-RTT outliers, and burst mode gathers enough samples to converge within 5 s after reconnect.

## Harness

Run:

```bash
bun run test:clock
```

The Node harness simulates ≥10 clients against the signaling server and logs p50/p95 offset error. Target: median error **&lt; 5 ms** on LAN / localhost.
