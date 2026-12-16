# Phase 3 validation (DEF-245)

Exit gate for the native mobile phase. **Nothing in the result tables has been measured yet**: every
row is `not run`. Automated checks run in CI; the rest needs real phones. `evaluatePhase3`
(`packages/core/src/metrics/phase3.ts`) turns the measured numbers into pass/fail, and an
unmeasured value is never a pass.

**P3-09 is deferred.** DEF-245's dependency on DEF-242 is waived for this report: nothing here relies on it.

## 1. Automated (CI)

| Check | Covers |
|---|---|
| `bun test` in `apps/mobile` | playback contract (expo-audio, native), calibration detector and session, route store, BLE and LAN discovery, host session, capture, now-playing, store readiness |
| `bun test` in `packages/core` | metrics including Phase 3 targets |
| `expo export` (CI `check`) | JS bundle only; **compiles no native code** |
| `eas build --profile development` | the only check that compiles Swift/Kotlin. Not run yet; add it to CI with DEF-267 |

## 2. Device runs (not run)

| Run | Target | iOS | Android |
|---|---|---|---|
| 3 native + 1 web node, skew | <= 15 ms (Wi-Fi), <= 25 ms (Bluetooth) | not run | not run |
| Reported vs loopback output latency | within 5 ms | not run | not run |
| 30 min locked screen, host and node | no drop-outs, 0 underruns | not run | not run |
| Calibration, native mic vs web mic, same room | median error <= 0.5 m and not worse than web | not run | not run |
| Raw-mic flags verified off | `constraintsHonored: true` | not run | not run |
| Bluetooth: reported vs acoustic latency, 2 speakers | table | not run | not run |
| BLE nearby rooms within 5 s, denied-permission fallback | works | not run | not run |
| LAN discovery with internet off | <= 3 s | not run | not run |
| Phone-hosted file playback, 3 nodes in sync | skew <= 15 ms | not run | not run |
| Phone system audio to nodes (Spotify, YouTube) | audible, in sync | n/a (DEF-267) | not run |

## 3. Store checklist

Generated from `app.json` by `checkStoreReadiness` (`apps/mobile/src/store/readiness.ts`) and kept
honest by its tests: microphone text says "only during calibration", background recording off,
background playback on (justification: locked-screen synchronized playback), every Android permission
has a written reason, iOS Bluetooth / local network / Bonjour strings present.

Permission copy to review before submission: Microphone (calibration only), Camera (QR), Bluetooth
(nearby rooms), Local Network (LAN rooms), Notifications (foreground service), Notification Access
(now-playing, Android), screen capture consent (system audio, Android). Store submission itself is out of scope.

## 4. Known gaps before a go/no-go

- No native code has been compiled or run on a device. Treat every native file as unverified.
- iOS: system audio (ReplayKit extension, DEF-267), now-playing (MusicKit / Spotify), cert pinning for a self-signed relay.
- Phone-hosted offline relay: see ADR 0004.
- Android `BLUETOOTH_SCAN` `neverForLocation` flag needs a config plugin.
- Acoustic latency is not yet fed into the live scheduler on mobile.
- Host hand-off when the hosting phone's app is killed has no server test.

## 5. Go / no-go for Phase 4

**No-go until section 2 has been run on at least one iOS and one Android phone and section 4 items marked
blocking have a decision.** Update this section with the measured table and the call.
