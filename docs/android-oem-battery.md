# Keeping playback alive on Android phones with aggressive battery managers

Swarm Speaker plays through a foreground media service, holds a wake lock and a Wi-Fi lock
while playing, and asks to be exempt from battery optimization. Some manufacturers add their
own battery managers on top of stock Android and can still stop background apps. This page
is the guidance the app links to. Menu names change between Android and skin versions, so
treat the paths as a starting point and use the vendor page for details.

The app shows the matching steps when it asks about battery optimization (see
`apps/mobile/src/android/oemHints.ts`). The vendor pages are on
[dontkillmyapp.com](https://dontkillmyapp.com/).

## What to turn off, by vendor

| Vendor | Where | What to change |
| --- | --- | --- |
| Samsung | Settings → Battery → Background usage limits | Take Swarm Speaker out of *Sleeping apps* and *Deep sleeping apps*; add it to *Never sleeping apps*. |
| Xiaomi (also Redmi, POCO) | Settings → Apps → Manage apps → Swarm Speaker | Battery saver: *No restrictions*. Turn on *Autostart*. |
| Oppo (also realme) | Settings → Battery → App battery management | Allow background activity and auto-launch. |
| OnePlus | Settings → Battery → Battery optimization | Choose *Don't optimize*; allow background activity under *Advanced optimization*. |
| Huawei (also Honor) | Settings → Battery → App launch | *Manage manually*: Auto-launch, Secondary launch and Run in background all on. |
| Vivo (also iQOO) | Settings → Battery → Background power consumption management | Choose *Allow high background power consumption*. |
| Other / stock Android | Settings → Apps → Swarm Speaker → Battery | Choose *Unrestricted*. |

## What the app does about it

- Plays through a foreground service with a visible media notification, so Android treats it
  as audible, user-visible work.
- Holds a partial wake lock and a Wi-Fi lock only while playing (and while paused or
  interrupted in a room), and releases them on leave, error or when the room closes.
- Offers a one-time prompt that opens the system battery settings. It never requests the
  battery-optimization exemption directly, because Play policy restricts that permission.
- Rejoins with the resume token if the OS kills the app or the network drops, and shows a
  notice when playback was stopped by the phone's battery saver.

## Not verified on devices yet

The paths above come from vendor documentation and common reports, not from testing
Swarm Speaker on each phone. The device results table in
[ADR 0003](adr/0003-mobile-stack.md) records what has been tried on real hardware.
