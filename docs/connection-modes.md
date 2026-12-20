# Connection modes and nearby rooms

A host chooses how its room is reached: **Cloud**, **Local network** (LAN) or **Bluetooth**.
`@swarm/core/connection` holds the rules both apps share (`availableHostModes`, `mergeNearby`,
`bestTransport`, `migrateLocalOnly`).

- **Who hosts what:** the desktop app can host all three. A plain browser hosts Cloud only. Phones are
  joiners only; they host nothing new in this design.
- **Room settings** (host only, web and desktop): three cards, disabled ones say why. The mode is fixed
  while a room is live; a new mode needs a new room.
- **Bluetooth rooms are app-only:** a browser cannot join them.
- **Nearby rooms** (mobile): one list merging mDNS (Wi-Fi) and Bluetooth LE adverts, one row per room
  code, with a badge per route. A Bluetooth advert on prefix `…8000-0000` means "heard nearby, join over
  the internet" (Cloud); on prefix `…8000-0001` it means "join over the Bluetooth data link".
  "Only nearby rooms, no internet" hides the Cloud route.
- **Not yet:** the Bluetooth card stays disabled and Bluetooth-only rooms are listed but not joinable
  until the Bluetooth link ships (see ADR 0005). Nothing about Bluetooth rooms has been measured on
  hardware.

## Phone side of the Bluetooth link (PR C)
The phone joins a Bluetooth-mode room with `joinBluetooth(code)`: `BleSocket` (a WebSocket-shaped socket)
runs the ADR 0005 frame stream over the native `NativeBleLink` (Swift/Kotlin), and `SignalingClient` is
unchanged apart from a socket factory. The network guard allows `ble://` URLs because no internet is used.

**Verification status:** the TypeScript is unit-tested with fakes. `NativeBleLink.swift` passes
`swiftc -typecheck` for iOS only. `NativeBleLink.kt` was not compiled. Neither has run on a device, and
no throughput, latency or loss number exists: the spike in `docs/bluetooth-link-spike.md` has not been run.

## Desktop as a viewer (PR D)
The desktop app lists nearby rooms too (`useDesktopNearby`): mDNS rooms plus Bluetooth adverts, merged by
`mergeNearby`, shown on the start page in the desktop app only. A plain browser cannot scan.

- **Joinable from desktop today:** Cloud rooms (opens the Join page with the code).
- **Listed but not joinable from desktop:** LAN rooms (the relay uses a self-signed certificate; a
  certificate-pinning bridge is not built, see ADR 0003) and Bluetooth rooms (the desktop has no
  Bluetooth client role).
- **Bluetooth rooms stay off on the desktop host** until an OS backend exists: `bt_backend_supported`
  returns false for the current `Unsupported` backends, so the Room settings card is disabled and
  explains it. A Bluetooth-mode room calls `bt_link_start` once the card can be enabled.
