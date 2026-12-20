# ADR 0005: Bluetooth LE data link (host side)

## Status

Accepted. The desktop host side is built against an in-memory mock only. **No real Bluetooth
backend has been run on hardware, and nothing in this ADR was measured.** The go/no-go spike in
`docs/bluetooth-link-spike.md` has not been run. The phone/laptop side is built from this document.

## Decision

A device with the Swarm app can join a desktop-hosted room over Bluetooth LE with no Wi-Fi. Only the
transport changes: everything above the link (`room.join`, clock sync, calibration, playback) uses the
same JSON text messages and binary audio frames as the WebSocket.

## Frame format

Every message on the link is one frame:

```
[type: u8][len: u32 big-endian][payload: len bytes]
```

| type | meaning | payload |
|---|---|---|
| 0 | text | UTF-8 JSON, identical to a WebSocket text message |
| 1 | binary | identical to a WebSocket binary message (audio frames) |

- Maximum payload is 65536 bytes (64 KiB). A larger `len`, or any other `type`, is a protocol error:
  the receiver closes the link. Do not try to resynchronise.
- A zero-length payload is valid.
- The transport splits each encoded frame across writes of at most the negotiated MTU (L2CAP: any
  chunk size; GATT: ATT MTU minus 3) and the receiver feeds every chunk into a streaming decoder
  that reassembles frames. Chunk boundaries carry no meaning and can fall anywhere, including inside
  the 5-byte header.

## Discovery

The host advertises one service UUID. The fixed prefix encodes the room's mode in its last group,
followed by the 32-bit FNV-1a hash of the room code as 8 lowercase hex digits (salt `swarm.ble.v1:`
+ upper-cased code; see `apps/mobile/src/discovery/ble.ts`):

| mode | UUID | meaning |
|---|---|---|
| cloud / LAN | `5357524d-5350-4b52-8000-0000` + hash | heard nearby; join over the internet or LAN (unchanged) |
| bluetooth | `5357524d-5350-4b52-8000-0001` + hash | join over the Bluetooth data link |

The desktop host advertises the `0001` prefix when the room runs in Bluetooth mode and `0000`
otherwise. A scanner reports `{code, mode: "cloud" | "bluetooth", rssi}`, with the mode taken from the
prefix. The GATT service UUID below (`...0000ffff`) is a different UUID and is unchanged. No name, id
or other data is advertised. The code is not secret; a scanner resolves hash to code by searching
the code space.

## Connection

The host exposes one GATT service, UUID `5357524d-5350-4b52-8000-00000000ffff`, with:

| characteristic | UUID | properties | value |
|---|---|---|---|
| PSM | `5357524d-5350-4b52-8000-00000000fff0` | read | L2CAP PSM as u16 big-endian. `0` means "no L2CAP, use GATT" |
| GATT rx | `5357524d-5350-4b52-8000-00000000fff1` | write without response | central writes frames to the host |
| GATT tx | `5357524d-5350-4b52-8000-00000000fff2` | notify | host notifies frames to the central |

The central reads `fff0`. If the PSM is non-zero (and the central supports L2CAP CoC) it opens an
L2CAP channel to that PSM and runs the frame stream over it. Otherwise it subscribes to `fff2` and
writes to `fff1`, with the same frame stream split across MTU-sized writes/notifications.

## Auth

None at the link layer. The room code and join token travel in the normal `room.join` message,
exactly as over a WebSocket. The first frame a central sends is expected to be `room.join`.

## Audio

Bluetooth links receive a second Opus stream at 64 kbps (20 ms frames) **instead of** the normal
stream. WebSocket links never receive it. Binary frames carry the same packet layout as the normal
stream, only the bitrate differs.

## Limits

The host holds at most N simultaneous Bluetooth links (default 5, configurable). A further central is
refused: the host closes the link at once. Rooms still enforce their own capacity (`ROOM_FULL`).

## Platform caveats (honest)

- macOS, Linux, iOS and Android can do L2CAP channels; the host publishes a PSM on those.
- **Windows has no L2CAP server API**, so a Windows host publishes PSM `0` and uses GATT only, which
  is slower and may not carry the audio rate.
- macOS has a GATT-only CoreBluetooth backend (PSM `0`, no L2CAP, no scanning), not hardware
  verified. Linux (BlueZ) and Windows return `Unsupported`. A peripheral cannot hang up on a central
  on CoreBluetooth, so closing a link ends the host's side and the phone notices by timeout.
- A macOS app needs `NSBluetoothAlwaysUsageDescription` (`apps/desktop/src-tauri/Info.plist`) or the
  OS aborts it when Bluetooth is first used.
- No throughput, latency or loss number exists yet.
