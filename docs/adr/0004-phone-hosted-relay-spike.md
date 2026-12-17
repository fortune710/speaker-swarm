# ADR 0004: Phone-hosted local relay (spike result)

## Status

Spike done for P3-10 (DEF-243). The relay itself is **not built**; it needs the follow-up below.

## Question

Can a phone host a room with no internet (an embedded relay on the phone)?

## Findings

- The room engine (`apps/server`: `Room`, `RoomRegistry`, `MessageRouter`, `roomState`) is plain TS, but
  it is not portable to Hermes today: `Bun.nanoseconds()` (config), `node:crypto` HMAC, `randomInt` and
  `timingSafeEqual` (tokens, registry), `Buffer` base64url, and `import.meta.dir` in config/assets.
- A phone also needs a native WebSocket server (Swift `Network.framework`, Kotlin with a WebSocket
  server library) that hands connections to that engine.
- Hosting a *cloud* room from the phone is done (P3-11 foundation: `createRoom`). Only the offline relay is open.
- Phones can already join a desktop LAN relay: Bonjour/NSD discovery, local-only guard, and a pinned
  certificate path (Android only; iOS fails closed and needs a `ws://` relay or a native pin).

## Decision

Extract the room engine into a runtime-neutral package (`packages/relay-core`) with injected clock,
HMAC and random source, keep `apps/server` as a thin Bun adapter, then add the native WebSocket
server modules. Tracked as its own ticket. Mobile advertises such a room with `buildTxt({ tls: false })`.
