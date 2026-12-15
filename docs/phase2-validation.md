# Phase 2 validation (DEF-233)

This is the exit gate for the desktop phase. **Nothing in the results tables below has been
measured yet**: every row is `not run`. The automated parts run in CI; the rest needs the
hardware listed in each section. Fill in the tables as the runs happen, and turn every miss
into a tracked issue.

## 1. Automated checks (CI, every OS)

| Check | Where | Covers |
|---|---|---|
| `cargo test -p swarm-output` | ubuntu | delay line, schedule, drift control (simulated +/-50 ppm over a compressed 30 min), engine, resampler |
| `cargo test -p swarm-relay` | ubuntu, windows, macos | LAN relay, TLS, discovery |
| `bun test` (core, server, web) | ubuntu | protocol, speaker nodes, delay sync, calibration slot split |

A passing simulation shows the correction logic holds the buffer within 25 ms. It does not
show that real Bluetooth speakers do.

## 2. Cross-OS QA matrix (macOS 13+, Windows 10/11, Linux)

Mark `pass`, `fail` (link the issue) or `not run`.

| Feature | macOS | Windows | Linux |
|---|---|---|---|
| App starts, create and join a room | not run | not run | not run |
| System audio capture | not run | not run | not run |
| List outputs; Bluetooth ones flagged | not run | not run | not run |
| Play to 2+ Bluetooth speakers plus the built-in output | not run | not run | not run |
| Per-speaker delay nudge changes timing | not run | not run | not run |
| Speaker appears on the map after calibration | not run | not run | not run |
| Unplug one speaker mid-song: others keep playing, no crash | not run | not run | not run |
| Re-plug: speaker comes back and is re-measured | not run | not run | not run |
| Now Playing footer (Spotify / browser / system player) | not run | not run | not run |
| Quit the app: all speaker streams stop | not run | not run | not run |

## 3. Sync test: 30 minutes of music and video

Setup: host on system audio, 2 or more phones on Wi-Fi, 2 or more Bluetooth speakers paired
to the host, one phone as the calibration microphone. Run a calibration, then play 30 minutes
of music and, separately, 30 minutes of video.

How to measure: record the room with a phone at the listening position every 5 minutes while a
click track plays, and measure the offset between each device's click in the recording.

| Pair | Target | Measured at 5 / 15 / 30 min | Result |
|---|---|---|---|
| Wi-Fi phone vs Wi-Fi phone | <= 15 ms | not run | not run |
| Bluetooth speaker vs Bluetooth speaker (calibrated) | <= 25 ms | not run | not run |
| Bluetooth speaker vs Wi-Fi phone (calibrated) | <= 25 ms | not run | not run |

Video: record the playout delay at which lips and sound line up on each setup and put the
recommended value here (not run).

## 4. Offline hotspot test

10 or more phones join a host on a phone hotspot with mobile data off (or a Wi-Fi network with no
internet), scan the QR code, calibrate, and play music from system audio.

Result: not run (needs 10+ phones and the LAN relay from PR #12).

## 5. Go / no-go for Phase 3

Post the decision here once sections 2 to 4 have results. Until then: **no decision**.
