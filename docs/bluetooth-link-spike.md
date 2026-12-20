# Bluetooth-only devices: feasibility spike (Part B)

Goal: let a phone, tablet or laptop running the Swarm Speaker app join a room and play over a
Bluetooth LE data link, with no Wi-Fi or internet. The device is an ordinary room node: it
calibrates by sound and appears on the map. Only the transport changes.

**Status: the link's host side is built against an in-memory mock; the spike itself has not been
run and nothing below has been measured.** The protocol is in `docs/adr/0005-ble-data-link.md`. The
macOS backend (`swarm-btlink/src/macos.rs`) is a GATT-only CoreBluetooth peripheral: it compiles and
its radio-independent core is unit-tested, but it has **not been run against a phone**. It does not
publish L2CAP (the PSM characteristic reads 0) and does not scan. The Linux (BlueZ) and Windows
backends are *not* implemented and return `Unsupported`. The spike below is what decides whether
they, and macOS L2CAP, get built.

## Running the host side on a Mac

From a normal Terminal (not from inside another app: macOS aborts a process whose responsible app has
no Bluetooth usage description, and allows it for Terminal after you accept the prompt):

```
cd apps/desktop/src-tauri
cargo run -p swarm-btlink --example spike_host -- SPIK
```

It advertises room `SPIK`, waits for a central, then sends numbered frames: 10 s at 16 KB/s, 10 s at
8 KB/s, 20 s flat out. Connect from a phone with any BLE tool (nRF Connect, LightBlue): find the
device advertising `5357524d-5350-4b52-8000-0001...`, connect, subscribe to
`5357524d-5350-4b52-8000-00000000fff2`. The host prints the rate the OS accepted and the number of stalls.
That is *accepted*, not *delivered*: loss and one-way latency still need a receiver that counts the
sequence numbers (first 4 bytes after the 5-byte frame header) and compares the timestamp (next 8).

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

## Build order

Done (host side, mock only, tests on every OS; no hardware involved):

1. The relay's connection loop runs over a `Link` trait (`crates/swarm-relay/src/link.rs`):
   WebSocket implements it, `MockLink` runs the same protocol suite in memory.
2. `crates/swarm-btlink`: frame codec (`[type][len u32 BE][payload]`, 64 KiB cap, streaming
   decoder), `BtLinkApi` with `MockBtLinkApi`, the link host (max links, advertise/stop tied to the
   room), nearby scan with hash-to-code resolution, and per-OS stubs that report `Unsupported`.
3. A 64 kbps Opus stream (`swarm-capture/src/streams.rs`) sent alongside the normal one; the relay
   delivers it only to Bluetooth links and the normal one only to WebSocket links.
4. Tauri commands `bt_link_start`, `bt_link_stop`, `nearby_scan_start`, `nearby_scan_stop`,
   `nearby_lan_rooms` and the `nearby://changed` event.

Not done:

- Real Bluetooth backends on macOS, Linux and Windows (each needs the spike's hardware).
- The phone/laptop side of the link and its loopback WebSocket for `SignalingClient` (DEF-234).
- A Rust test client standing in for a phone in CI.
- Every measurement in the table above, and the go/no-go decision.
- Wiring the web UI to call the new commands.

Each step stays tests first.
