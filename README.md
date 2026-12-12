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
