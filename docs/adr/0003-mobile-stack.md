# ADR 0003: Mobile Stack (P3-01, DEF-234)

## Status

Accepted — 2026-12-13 (scaffold landed; on-device results below are still to be recorded)

## Context

Phase 3 needs iOS 16+/Android 10+ apps with background and lock-screen playback,
low-latency native audio, raw mic capture for chirp calibration, and native Bluetooth
route handling. The PRD allowed Tauri v2 Mobile, a native wrapper, or React Native/Capacitor.

## Decision

Use **React Native with Expo (SDK 58)** in `apps/mobile`, chosen for the native
capabilities it can reach.

- Navigation: `expo-router` with a floating glass tab bar (`expo-glass-effect`, real
  Liquid Glass on iOS 26+, translucent fallback elsewhere).
- Audio: `expo-audio` for playback and background session; custom native modules
  (P3-05 / P3-06) are added later through the dev client.
- UI: beUI Native components (copied into `src/components/ui` with `bunx beui-native add`),
  styled with Uniwind (Tailwind v4). Tokens mirror `apps/web/src/styles.css`.
- Monorepo: workspace member importing `@swarm/core`. Requires the hoisted bun linker
  (`bunfig.toml`); the isolated store creates duplicate native modules that Metro and
  `expo-doctor` reject.
- Runs as a **development build**, not Expo Go (`expo-dev-client`).

## Consequences

- **The web UI is not reused.** RN components replace the DOM UI; only `@swarm/core`
  logic (clock, protocol, spatial math, solver) is shared. This differs from the
  assumption in the P3-01 ticket.
- **No AudioWorklet in RN.** Chirp detection must run in Hermes JS, the Rust core
  (P2-02), or a native module fed by raw mic capture (P3-06).
- `expo-audio` covers background playback and lock-screen controls. On Android,
  `shouldPlayInBackground` needs `setActiveForLockScreen` and `interruptionMode: "doNotMix"`,
  otherwise the OS stops playback after about 3 minutes. Scheduled-start playback on a
  shared clock and output-latency reporting are not provided by it, so P3-05 adds
  AVAudioEngine / Oboe modules.
- beUI Native is v0.1.0 from a single maintainer. We own the copied source.

## Fallback

If background sync or latency targets cannot be met with Expo modules, keep Expo as the
shell and move the audio engine into native modules. If Expo itself blocks us, fall back
to a native Swift/Kotlin wrapper around the shared core.

## Spike results (to fill in on device)

| Check | iOS | Android |
| --- | --- | --- |
| Test tone keeps playing ≥5 min, screen locked | _pending_ | _pending_ |
| Lock-screen controls shown | _pending_ | _pending_ |
| Glass tab bar renders | _pending (iOS 26+)_ | n/a (fallback) |
| Mic latency / BT route read | _pending (P3-06/07)_ | _pending (P3-06/07)_ |

Verified in CI-equivalent checks: `tsc`, `eslint`, and `expo export` for iOS and Android
(bundles `@swarm/core` and Uniwind).
