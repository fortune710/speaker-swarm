# ADR 0001: Web Framework Choice

## Status

Accepted — 2026-12-11

## Context

Phase 1 needs a browser host/participant client that:

- Unlocks Web Audio from a single user gesture
- Loads an AudioWorklet for chirp detection
- Speaks a typed WebSocket protocol to the signaling server
- Shares pure TypeScript with `packages/core` (clock sync, DSP, protocol)

The PRD left the choice open between React + Vite and SvelteKit.

## Decision

Use **React 19 + Vite + TypeScript** for `apps/web`.

## Consequences

- Vite's plugin ecosystem gives a first-class AudioWorklet bundling path (dev + production).
- React Router covers `/`, `/host/:code`, and `/join` without a full-stack framework.
- The signaling server remains a separate Bun process; Vite proxies `/ws` and `/rooms` in development.
- SvelteKit remains a viable future option if we want SSR or file-based routing, but React matches the team's existing skill set and the AudioWorklet/Vite needs of Phase 1.

## Alternatives Considered

1. **SvelteKit** — excellent DX, but adds SSR/adapters we do not need for a client-only room UI.
2. **Next.js** — heavier than required; App Router SSR is unused for this local-signaling MVP.
