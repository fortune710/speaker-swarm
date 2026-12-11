# Redis State Store

Under high concurrency, room metadata and asset descriptors should not grow unbounded in VPS RAM. The signaling server keeps **WebSocket sockets process-local** and puts durable / shareable metadata behind a `StateStore`.

## Backends

| Backend | When | Notes |
| --- | --- | --- |
| `MemoryStateStore` | Default (`REDIS_URL` unset) | Zero-config `bun run dev` and CI |
| `RedisStateStore` | `REDIS_URL` set | Native Redis TTLs for idle rooms, resume grace, tombstones, asset metadata |

## Environment

| Variable | Default | Description |
| --- | --- | --- |
| `REDIS_URL` | _(unset)_ | Redis connection URL, e.g. `redis://127.0.0.1:6379`. When unset, memory store is used. |
| `REDIS_KEY_PREFIX` | `swarm:` | Key namespace prefix for all Redis keys |

Related TTLs (also applied as Redis `EXPIRE` when Redis is enabled):

| Variable | Default | Store usage |
| --- | --- | --- |
| `IDLE_TIMEOUT_MS` | `1800000` (30m) | Room record TTL / idle sweep |
| `RESUME_GRACE_MS` | `15000` | Resume token TTL |
| `ASSET_TTL_MS` | `3600000` (1h) | Asset metadata TTL |
| Tombstone | 24h (fixed) | `ROOM_EXPIRED` markers |

## Key layout (`REDIS_KEY_PREFIX` = `swarm:`)

```
swarm:rooms                         SET of active room codes
swarm:room:{code}                   JSON RoomRecord (+ idle TTL)
swarm:room:{code}:nodes             HASH nodeId → NodeRecord
swarm:room:{code}:resume:{token}    JSON ResumePending (+ resume TTL)
swarm:room:{code}:asset:{assetId}   JSON RoomAsset (+ asset TTL)
swarm:room:{code}:assets            SET of assetIds
swarm:tombstone:{code}              JSON Tombstone (+ 24h TTL)
```

## What stays process-local

- Live `ServerWebSocket` references on `ConnectedClient`
- Per-connection rate-limit windows
- Ephemeral transport / readiness sets for the current process

Node **roles**, **resume tokens**, **asset metadata**, and **ROOM_EXPIRED** tombstones are durable in the store so they can expire via Redis TTL without holding process memory forever.
