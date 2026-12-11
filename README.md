# Swarm Speaker

Multi-device synchronized speaker swarm — Phase 1 web MVP.

## Stack

- **Bun** workspaces (`apps/web`, `apps/server`, `packages/core`)
- **React + Vite + TypeScript** web client ([ADR 0001](docs/adr/0001-web-framework.md))
- Shared pure TypeScript core (protocol, clock sync, playback, DSP)

## Quick start

```bash
bun install
bun run dev
```

- Web: http://localhost:5173  
- Signaling: http://localhost:8787 (`/healthz`, `/ws`)

### Optional Redis (production / multi-room)

By default the signaling server uses an in-memory `StateStore` (zero config). Set `REDIS_URL` to back room metadata, resume tokens, asset descriptors, and `ROOM_EXPIRED` tombstones with Redis TTLs — WebSocket sockets stay process-local.

| Variable | Default | Description |
| --- | --- | --- |
| `REDIS_URL` | _(unset)_ | e.g. `redis://127.0.0.1:6379` |
| `REDIS_KEY_PREFIX` | `swarm:` | Redis key namespace |

See [docs/redis-state-store.md](docs/redis-state-store.md) and [docs/asset-blob-store.md](docs/asset-blob-store.md) (streamed uploads / S3 extension point).

## Scripts

| Command | Description |
| --- | --- |
| `bun run dev` | Web + signaling server |
| `bun run test` | Unit/integration tests |
| `bun run lint` | ESLint |
| `bun run typecheck` | TypeScript across workspaces |
| `bun run build` | Production build (incl. AudioWorklet) |
| `bun run test:load` | 30-client room load test |
| `bun run test:clock` | ≥10-client clock sync harness |

## Phase 1 issues

Implements DEF-191 … DEF-200 (scaffold, signaling, host/join UI, roles, clock sync, playback, assets, calibration, chirp DSP).
