# Mobile app (`apps/mobile`)

Expo (React Native) app that joins a Swarm Speaker room as a speaker node (DEF-235, P3-02).
See ADR 0003 for why Expo.

## What the shell does

- **Join:** 4-character code, or the in-app QR scanner (`/scan`). A scanned link carries its own
  server origin, so one build joins both cloud rooms and LAN-relay rooms.
- **Node session:** WebSocket signaling (`src/signaling`), room state (`src/room`), NTP-style clock sync
  via `@swarm/core/clock`, presence, and node health (degraded when backgrounded, low battery).
- **Permissions:** microphone (calibration only), camera (QR), notifications. Each is explained in-app
  before the system prompt; native prompt text lives in `app.json`.
- **Native bridge:** `modules/swarm-audio` (Swift/Kotlin Expo module) reads audio route and output
  latency. P3-03 to P3-07 build on it.
- Not yet: playing room audio (P3-03/P3-05) and calibration capture (P3-06).

## Running it

```bash
cd apps/mobile
EXPO_PUBLIC_SWARM_SERVER_URL=https://your-server bunx expo run:ios   # or run:android
bun run test        # unit + integration tests (the latter start the real signaling server)
```

It needs a development build (`expo-dev-client`), not Expo Go.

## Minimum OS

- Android 10 (API 29) and up.
- **iOS 16.4 and up.** The ticket says iOS 16+, but Expo SDK 58 rejects any deployment target
  below 16.4, so 16.0 to 16.3 are not supported.

## Builds and release (EAS)

`.github/workflows/mobile.yml` runs checks on PRs and, by manual dispatch, EAS builds and store
submissions. These need things that are not in the repo:

| Prerequisite | Used for |
| --- | --- |
| Apple Developer account and App Store Connect app | iOS signing, TestFlight (`submit.production.ios.ascAppId` in `eas.json`) |
| Google Play Console app with the first upload done manually | Play internal track |
| `EXPO_TOKEN` GitHub secret | EAS CLI in CI |
| Credentials in EAS (`eas credentials`) and a Play service account key | Signing and Play submission |
| Real server URLs in the `env` of `eas.json` profiles | The default signaling server |

`app.json` uses the placeholder bundle id `app.swarmspeaker.mobile`; change it before the first store build.
