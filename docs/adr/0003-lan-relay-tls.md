# ADR 0003: Embedded LAN relay in Rust, served over self-signed HTTPS

## Status

Accepted. Covers DEF-223 (embedded LAN relay) and DEF-224 (mDNS discovery, local-only mode).

## Context

The desktop app must run a swarm with no internet. Phones join by scanning a QR code, then use the
mic for calibration. Browsers only expose `getUserMedia` in a secure context, and a plain
`http://192.168.x.x` page is not one.

## Decision

- **Rust relay in the Tauri backend** (`crates/swarm-relay`, no Tauri dependency, so CI tests it
  without a webview). It speaks the P1-02 JSON protocol subset. The Bun server is not bundled.
- **Self-signed HTTPS.** The relay generates a certificate at start-up with the LAN IPs,
  `localhost` and `127.0.0.1` as SANs. The QR opens `https://<lan-ip>:<port>/join?c=XXXX`. A phone
  accepts the certificate warning once, after which the page is a secure context.
- **Plain loopback listener for the host.** The host's own webview cannot trust that certificate,
  so the relay also listens on `127.0.0.1` over plain HTTP/WS. Both listeners share one room.
- **One room per relay.** The relay lives and dies with its room: it stops when the host leaves,
  the host socket stays gone past the resume grace, the room idles out, or the app stops it.
- **Minimum LAN size is one joiner plus the host.** The ticket said "≥3 phones"; tests use 1.

## Consequences

- Users see a certificate warning once per phone. Accepted for no-install onboarding.
- Safari/Chrome behaviour with the self-signed certificate is a manual check (see `docs/lan-mode.md`).
- Joining another desktop's room from the desktop app hits the same certificate problem and is
  not built yet.

## Alternatives Considered

- **Local CA + install profile:** cleaner after setup, but heavy on iOS and Android.
- **Bun-compiled sidecar of `apps/server`:** full protocol parity at once, but adds ~60 MB and moves
  away from the ticket's "in the Rust backend".
