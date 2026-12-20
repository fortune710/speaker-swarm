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
