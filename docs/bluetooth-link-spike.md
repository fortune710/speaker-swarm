# Bluetooth-only devices: feasibility spike (Part B)

Goal: let a phone, tablet or laptop running the Swarm Speaker app join a room and play over a
Bluetooth LE data link, with no Wi-Fi or internet. The device is an ordinary room node: it
calibrates by sound and appears on the map. Only the transport changes.

**Status: not started. Nothing below has been measured.** This is the procedure and the bar
the spike must clear before any link code is written (plan: "go/no-go before building").

## Why the app has to be installed

- A browser cannot do it. Web Bluetooth is LE-only, is missing on iPhone Safari, and exposes no
  fast data channel.
- Phones and most laptops cannot act as a Bluetooth speaker, so the usual A2DP audio profile is
  unavailable to us.
- Bluetooth LE data channels (L2CAP) exist on macOS, Linux, iOS and Android. Windows does not
  offer them, so it would need the slower GATT notifications.

## What to measure

For each pair, with the host app on a laptop and the other end on a phone or a second laptop:

| Pair | Link type | Sustained throughput (KB/s) | One-way latency p50 / p99 (ms) | Loss at 16 KB/s and 8 KB/s | Max links held at once |
|---|---|---|---|---|---|
| macOS host to iPhone | L2CAP | not run | not run | not run | not run |
| macOS host to Android | L2CAP | not run | not run | not run | not run |
| Linux host to Android | L2CAP | not run | not run | not run | not run |
| Windows host to Android | GATT notify | not run | not run | not run | not run |
| macOS host to Windows laptop (app) | not run | not run | not run | not run | not run |

Method (three separate runs, 10 minutes each at 1 m and at 5 m with a person walking between):

1. **One-way latency.** The host sends 20 ms frames with a sequence number and a send timestamp; the
   device records its own receive time. Both ends first estimate their clock offset with the room's
   normal clock sync (or, if that is unavailable over the link, with a short ping exchange that is
   subtracted afterwards). Report p50 and p99 of `receive - send - offset`. Do not halve a round trip: the
   two directions can differ a lot.
2. **Loss at the audio rate.** 320-byte frames every 20 ms (about 16 KB/s), then 160-byte frames
   (about 8 KB/s, the planned rate for Bluetooth-linked nodes). Count missing sequence numbers.
3. **Sustained throughput.** Send as fast as the link accepts for 60 s, at least at the gate (2x the
   applicable rate: 32 KB/s and 16 KB/s), and report the achieved rate and any stalls.

Add devices one at a time and record when the first link drops or throughput collapses.

## Go / no-go bar

Go for a platform pair only if all of the following hold in the measurements above:

1. Sustained throughput is at least 2x the audio rate (so 32 KB/s at the full rate).
2. Loss at the audio rate is under 1%, and the p99 one-way latency is under 100 ms (the playout
   delay absorbs jitter up to about 250 ms).
3. At least 3 simultaneous links hold for 10 minutes.

If a pair fails, it is limited to signalling only (join, map, controls) or dropped, and the
findings say so. A platform that cannot carry audio does not block the others.

## If go: build order (not started)

1. Refactor the relay's connection loop in `crates/swarm-relay/src/server.rs` to a small `Link`
   trait (send and receive text and binary frames) implemented by WebSocket today and Bluetooth
   later. The existing relay tests must stay green.
2. `crates/swarm-bluetooth-link` behind a per-OS `*Api` trait with an in-memory mock, advertising a
   hash of the room code so nearby devices can find the room.
3. A lower-bitrate audio stream (about 64 kbps) for Bluetooth-linked nodes in `src-tauri/src/capture.rs`.
4. On the device, expose the link to the web client as a loopback WebSocket on 127.0.0.1 so
   `SignalingClient` is unchanged. Laptops with the desktop app first; phones wait for the mobile
   app (DEF-234).
5. A Rust test client that stands in for a phone in CI.

Each step is tests first.
