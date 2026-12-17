# Mobile app (`apps/mobile`)

Expo (React Native) app that joins a Swarm Speaker room as a speaker node and plays the room's
audio in sync (DEF-235 P3-02, DEF-236 P3-03, DEF-237 P3-04). See ADR 0003 for why Expo.

## What the shell does

- **Join:** 4-character code, or the in-app QR scanner (`/scan`). A scanned link carries its own
  server origin, so one build joins cloud rooms. LAN-relay rooms are browser-only for now: the relay
  serves a self-signed certificate (ADR 0003, LAN relay) and the native client has no trust path
  for it, so a `wss://` LAN join fails from the app. Use a browser on the phone for LAN mode.
- **Node session:** WebSocket signaling (`src/signaling`), room state (`src/room`), NTP-style clock sync
  via `@swarm/core/clock`, presence, and node health (degraded when backgrounded, low battery).
- **Permissions:** microphone (calibration only), camera (QR), notifications. Each is explained in-app
  before the system prompt; native prompt text lives in `app.json`.
- **Native bridge:** `modules/swarm-audio` (Swift/Kotlin Expo module) reads audio route and output
  latency. P3-03 to P3-07 build on it.
- **Playback:** see "Synchronized playback" below.
- Not yet: the low-latency native audio engine (P3-05) and calibration capture (P3-06).

## Synchronized playback

`src/playback` plays the host's audio on the shared timeline. Everything outside the audio engine
is plain TypeScript with injected clocks and timers, so it is unit-tested without a device.

| Piece | Job |
| --- | --- |
| `PlayerPort` (class) | What the app uses. Takes a `PlayerBackend` in its constructor; owns play/pause intent, status de-duplication, seek clamping and error containment. |
| `PlayerBackend` | The method set an engine implements. `ExpoAudioBackend` today, `FakeBackend` in tests, native engines in P3-05. Swapping engines means passing a different class (`createPlayerPort({ backend: Other, fallback: ExpoAudioBackend })`). |
| `ScheduleResolver` | Turns host-time `transport.*` commands into local-time plans (start, hold, wait for asset, wait for clock). Re-derived on every call, so late assets and clock changes land on the right position. |
| `DriftLoop` | Every 250 ms: rate nudges (0.999 to 1.001) for small error, a rate-limited exact seek at 40 ms or more. |
| `PlaybackSession` | Executes plans: pre-seek then start on time, switch asset, hold. Reports `idle / loading / ready / playing / interrupted / error` plus a skew readout about once a second. |
| `AssetStore` | One player per asset, shared downloads, LRU cache of 3. Relative asset URLs from the server are resolved against the server origin. |
| `InterruptionDetector` | expo-audio has no interruption event, so it infers one from status versus intent. After the OS resumes, the session re-seeks to the live position. |
| `KeepAlive` | 20 s without any server message replaces the socket and rejoins with the resume token. |

A node whose clock has fewer than 3 samples waits instead of guessing a position.

### iOS (P3-03)

Background playback uses expo-audio's `UIBackgroundModes: audio` and a `doNotMix` session with
`keepAudioSessionActive`. Calls, Siri and other apps are handled as interruptions and re-synced.
The lock screen shows "Swarm Speaker, Room XXXX" as a live stream; pressing pause there mutes this
node only (nothing is sent to the room), and play re-syncs it. A true "Leave" on the lock screen
needs a native `MPRemoteCommandCenter` command and is not built.

#### App Review justification (background audio)

> Swarm Speaker turns phones into synchronized speakers. A user joins a room and the app plays
> the host's audio through that phone, which must continue with the screen locked or the app in
> the background, as with any music or speaker app. The app uses the audio background mode only
> while the user is in a room playing audio. The microphone is used only during room
> calibration, with a prompt that says so, and is never used in the background.

### Android (P3-04)

- **Foreground service:** `setActiveForLockScreen` starts expo-audio's media foreground service
  (a visible media notification). Without it Android stops background playback after about 3 minutes.
- **Second notification:** a small ongoing "Connected to room XXXX" notification with a **Leave**
  button (expo-audio's notification has no custom action). Needs notification permission; if denied,
  playback still works.
- **Wake and Wi-Fi locks:** `modules/swarm-audio` holds a partial wake lock and a Wi-Fi lock from
  the first `playing` until idle, error, leave or room close.
- **Battery:** a one-time card on the Room screen opens the system battery settings, with vendor
  steps from `src/android/oemHints.ts` and `docs/android-oem-battery.md`. The app never requests the
  exemption directly (Play policy).
- **Audio focus:** a temporary loss pauses and the OS resumes it (the session re-syncs); a permanent
  loss stays "interrupted" and the Room screen shows **Resume audio**.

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

The iOS bundle id and Android package are both `app.speaker.swarm`.

## Pinning the Xcode version

EAS picks Xcode through the iOS build **image**: `build.<profile>.ios.image` in `eas.json`.
Preview and production pin `macos-tahoe-26.6-xcode-27.1` (the image EAS maps to its `sdk-58`
alias), so builds don't change when EAS moves `latest` or `auto` to a newer Xcode. Use the same
image for both profiles so what you test is what you ship.

When you move to a new Expo SDK or want a newer Xcode, pick a name from
[Build server infrastructure](https://docs.expo.dev/build-reference/infrastructure/) and update both
profiles. That image currently ships Xcode 27.1 RC; check App Store Connect accepts it before the first submission.

## Native playback engine (P3-05)

`NativeBackend` drives the low-latency engine in `modules/swarm-audio` (AVAudioEngine on iOS,
`AudioTrack` with `PERFORMANCE_MODE_LOW_LATENCY` on Android; no NDK). `createPlayerPort({ native: true })`
uses it and falls back to expo-audio when the binary has no native player. Rate slews are clamped to
0.999 to 1.001. It also takes live 48 kHz PCM frames (`pushLiveFrame`) for the stream pipeline.

Device checks (not run yet, recorded here when done): skew <= 10 ms with 3 native + 1 web node;
reported latency within 5 ms of loopback; 30 min with zero underruns on iOS and Android.

## Calibration on the phone (P3-06)

`MobileCalibrationSession` speaks the same `calib.*` protocol as the web client. The native raw mic
(iOS `.measurement` mode; Android `UNPROCESSED`, falling back to `VOICE_RECOGNITION`) streams
samples to `ChirpDetector` (core `MatchedFilter` + first-strong-peak), which returns scalars only.
The mic runs only between `calib.prepare` and report/cancel/done/background, and a "Microphone on"
card shows while it does. `calib.ready` reports `constraintsHonored: false` when the OS kept
processing on. Native chunk times are anchored to the host clock at the first chunk; the constant
offset cancels in the TDoA between emitters.

Device checks (not run yet): processing flags verified off on test devices; median position error
<= 0.5 m and no worse than web-only in the same room.

## Bluetooth routes (P3-07)

`RouteStore` follows `routeChanged` events (iOS `routeChangeNotification`, Android `AudioDeviceCallback`),
classifies the output (Bluetooth > wired > speaker), de-duplicates, and raises a recalibration notice when
Bluetooth connects, disconnects or switches device. The OS-reported latency is only a starting offset:
`resolveOutputLatencyMs` always prefers an acoustic measurement. Losing a Bluetooth speaker shows a notice
and never auto-plays on the phone speaker.

Device deliverable (not run yet): reported vs acoustic latency on at least two Bluetooth speakers.

## Nearby rooms over Bluetooth LE (P3-08)

A host advertises one 128-bit service UUID: the fixed Swarm prefix plus a 32-bit hash of the room code
(iOS cannot advertise service data, so the hash rides in the UUID). It carries no name, device id or
user data. Joiners scan for that prefix in the foreground, resolve the hash to the 4-character code
locally, and list rooms strongest-signal first (RSSI is a sort hint only, never positioning).
Entries expire after 10 s. Denied permission, Bluetooth off and no-BLE all fall back to code/QR.
The room code is not a secret (it is on the host's screen), so the hash is obfuscation, not auth.

Open device checks: Android 12+ needs the `neverForLocation` manifest flag on `BLUETOOTH_SCAN`
(config plugin, not yet added) or location permission; verify on iOS and Android 10 to 14.

## LAN discovery and local-only mode (P3-10)

Rooms are found over Bonjour (iOS) / NSD (Android) on `_swarmspeaker._tcp`, with the desktop relay's TXT
(`code`, `name`, `hb`) plus optional `fp` (certificate SHA-256) and `tls=0`. A room not re-announced
within 10 s disappears. "Use local network only" (Settings) makes the signaling client refuse any
non-private address (`NetworkGuard`, same ranges as the desktop). A `wss://` LAN relay is joined only
with a pinned fingerprint (Android native pin; iOS fails closed). The desktop relay does not yet
advertise `fp`, so joining a desktop relay from the app needs that follow-up. Phone-hosted offline relay:
see ADR 0004.

Device checks (not run): discovery <= 3 s with internet off; Android 10+/iOS 16.4+.

## Host mode (P3-11)

A phone can create a room (`createRoom`), show a QR and the 4-character code, and pick one source:
a local file (uploaded to the room, then `transport.play` a 2 s lead ahead so every node is ready), or
the phone's system audio. System audio uses the desktop's wire format (48 kHz stereo, 20 ms frames,
host-clock stamps) through `LiveStreamHost`; `stream.start/stop/config/stats` are unchanged.

- **Android:** `AudioPlaybackCapture` through MediaProjection in a `mediaProjection` foreground service
  (manifest is merged from the module). Apps that opt out of capture are silent. Now-playing reads
  other apps' media sessions via Notification Access (the user enables it in Settings).
- **iOS:** system audio needs the ReplayKit broadcast extension (DEF-267) and now-playing needs
  MusicKit / Spotify App Remote. Until then iOS reports "not supported" and can host file playback only.
- Now-playing keeps the desktop's shape and limits (https or <= 300 KB PNG/JPEG artwork) and is shown on
  the host screen only; it is never sent to the server or nodes.
- Host screen: surround (`surround.set`), calibration (`calib.prepare` then `calib.start`), delay.

Device checks (not run): 3 nodes in sync from a phone host; 30 min locked-screen hosting; capture of
Spotify/YouTube on Android; Notification Access flow.

## iOS broadcast extension (P3-13, DEF-267)

System audio on iOS comes from a ReplayKit **Broadcast Upload Extension**: the user taps the system
broadcast picker, the extension receives other apps' audio, converts it to 48 kHz stereo PCM16 and
appends it to a ring file in an **App Group**; the app reads that ring in 20 ms frames
(`NativeBroadcastCapture.swift`) and sends it exactly like the Android capture.

- **Config plugin:** `plugins/broadcast-extension` adds the `SwarmBroadcast` target during `expo prebuild`
  (nothing under `ios/` is hand-edited). Pure parts live in `config.js` and are unit tested; the Xcode
  wiring is `index.js`. The App Group and the EAS `appExtensions` entry are also written statically in
  `app.json`, because EAS reads them before plugins run.
- **Identifiers:** app `app.speaker.swarm`; extension `app.speaker.swarm.broadcast`;
  App Group `group.app.speaker.swarm`; deployment target 16.4.
- **Manual Apple steps (someone with the team's Apple Developer account, once):**
  1. Register the App ID `app.speaker.swarm.broadcast` and the App Group `group.app.speaker.swarm`.
  2. Enable the App Groups capability on both App IDs and assign the group to each.
  3. Run `eas credentials` (or the first interactive `eas build --platform ios --profile development-device`)
     so EAS creates a provisioning profile for each target. Check `eas credentials` lists two.
- **CI:** the `dev-build` job runs `eas build` for Android (`development`) and a signed iOS device build
  (`development-device`) on PRs that touch `modules/`, `plugins/`, `app.json` or `eas.json`. Needs `EXPO_TOKEN`
  and iOS credentials already set up (non-interactive).
- **Review text:** ReplayKit is used only to share the phone's audio with the room the user is hosting;
  video and microphone are never read (the handler ignores everything but `.audioApp`).
- **Checked here:** `expo prebuild --platform ios` generates the target and dependency, and
  `xcodebuild -target SwarmBroadcast` compiles the extension for the simulator SDK. Not checked: the
  main app target, signing, an EAS build, or any device.
- **Device checks (not run):** broadcast from the picker delivers frames from Music or YouTube; the
  extension stays under its ~50 MB limit over 30 minutes (the ring is 1 MiB); sync with Android capture.

## iOS now-playing (P3-14)

The host footer shows what is playing, like the desktop, and it stays on the phone (never sent to the
room or server). On iOS two players are read, mirroring the desktop macOS two-player limit:

- **Apple Music:** `NativeNowPlaying.swift` reads the system music player (MediaPlayer's
  `MPMusicPlayerController.systemMusicPlayer`) and controls play/pause/next/previous. Needs the media
  library permission (`NSAppleMusicUsageDescription`); the host screen button asks the first time and opens
  Settings after that. **Not the MusicKit framework:** its artwork comes as `musicKit://` URLs (the footer
  only accepts https or a small PNG/JPEG), and it needs the MusicKit service on the App ID.
- **Spotify:** the Web API (`/me/player/currently-playing`, `play`, `pause`, `next`, `previous`) with PKCE sign-in
  (`expo-auth-session`), tokens in the keychain (`expo-secure-store`). **Not the App Remote SDK:** that is a
  binary framework with its own distribution, and it only works with the Spotify app open; the Web API
  needs no binary and also sees playback on other devices. Controls need Spotify Premium (free accounts get a
  quiet "no"). Rate limits are honoured (`Retry-After`).
- **Setup for Spotify:** create a free Spotify app, add the redirect URI printed by
  `AuthSession.makeRedirectUri({ scheme: "swarmspeaker", path: "spotify" })` (`swarmspeaker://spotify`),
  and set `EXPO_PUBLIC_SPOTIFY_CLIENT_ID` in the EAS build env. Without it the Spotify row is hidden. The
  Spotify app is in development mode until Spotify approves it: only users added to it can sign in.
- When both are present, the one that is playing wins; controls go to the one on screen
  (`combineNowPlaying`). Android is unchanged (media sessions already include Spotify).
- **Not checked:** native Swift beyond a syntax parse, the sign-in round trip, a real Spotify account, a device.
