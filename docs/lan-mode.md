# LAN / offline mode (DEF-223, DEF-224)

The desktop app can host a room with no internet: it runs a relay on the local Wi-Fi (or a phone
hotspot), serves the web client from the app, and advertises the room over mDNS.
Design rationale: [ADR 0003](adr/0003-lan-relay-tls.md).

## How it works

| Piece | Where | Notes |
|---|---|---|
| Relay | `apps/desktop/src-tauri/crates/swarm-relay` | One room per relay. Stops when the room drops. |
| Phones | `https://<lan-ip>:<port>/join?c=CODE` | Self-signed cert, accept once. Port is chosen at start. |
| Host webview | `http://127.0.0.1:<port>` | Plain loopback, same room. |
| Discovery | mDNS `_swarmspeaker._tcp` | TXT: `code`, `name`. Web joiners cannot use mDNS; they scan the QR. |
| Toggle | Start page, desktop app only | Hidden on web and on Tauri mobile (`useTauriRuntime` + `usePlatform`). |

The relay binds the first private IPv4 address. If the machine has several (Wi-Fi + Ethernet), only
the first is used. With no private address it refuses to start.

## Room lifetime

The relay stops, frees its port and withdraws its mDNS advert when:
host sends `room.leave`; host socket is gone longer than the resume grace (15 s default);
the room is idle past the idle timeout (30 min default); the app calls stop or quits.
A host that reconnects inside the grace window keeps the room. A node that leaves is removed and the
relay keeps running. Creating a new room restarts the relay, possibly on a new port.

## Firewall prompts

First start on each OS asks to allow incoming connections. Allow it on **private networks**.

- **macOS:** "Do you want the application to accept incoming network connections?" and, on newer
  versions, a **Local Network** permission. Without it mDNS silently sees nothing.
- **Windows:** Windows Defender Firewall prompt: tick *Private networks*. Public-network profiles
  block phones from reaching the relay.
- **Linux:** allow the relay port and UDP 5353 (mDNS), e.g. `ufw allow 5353/udp`. The port changes
  per start, so allow the app rather than a fixed port.

## Verify local-only makes no outbound calls

Automated: the relay refuses to bind a non-private interface and `NetworkGuard` rejects public
dials (`tests/discovery_local_only.rs`). Manual capture:

```bash
# macOS/Linux: any non-private IPv4 destination while hosting means a leak.
# `ip and` skips IPv6, so link-local fe80::/ff02:: LAN chatter is not a false positive.
sudo tcpdump -n -i any 'ip and not (dst net 10.0.0.0/8 or dst net 172.16.0.0/12 or dst net 192.168.0.0/16 or dst net 169.254.0.0/16 or dst net 224.0.0.0/4 or dst host 127.0.0.1)'
```

Turn Wi-Fi internet off (hotspot without data), enable *Use local network*, create a room, join from
a phone, then confirm the capture is empty. Not yet run on real hardware.

## Tests

```bash
cd apps/desktop/src-tauri
cargo test -p swarm-relay                                   # relay, TLS, discovery (in-memory)
cargo test -p swarm-relay --test mdns_real -- --ignored     # real mDNS, needs multicast
```

CI runs the first on Ubuntu, Windows and macOS. The real mDNS test runs there too but is allowed to
fail, because hosted runners may block multicast.

## Manual checklist (not yet done)

- [ ] iOS Safari and Android Chrome accept the certificate once and `getUserMedia` works.
- [ ] One phone joins over a hotspot with mobile data off; clock-sync RTT median < 5 ms.
- [ ] Two desktops on one LAN list each other's rooms within 3 s; closed rooms vanish within 10 s.
- [ ] 30 nodes streaming live audio: relay CPU < 50 % on a laptop. The automated `cpu_bench` test is
      an `#[ignore]`d placeholder; measure with Activity Monitor / `top` until it is written.
- [ ] Quitting the app frees the port (`lsof -nP -iTCP -sTCP:LISTEN`).

## Known gaps

- Calibration messages are relayed but the layout is not solved on the relay yet.
- Messages such as `node.health`, `latency.*`, `layout.*` are ignored, not served.
- No LAN room list or one-click join in the UI; the backend exposes `lan_rooms`.
- The start page still tries the cloud signaling URL on load.
