# AudioSource Interface

Phase 1 ships a transport-agnostic `AudioSource` in `packages/core` so pre-loaded spatial assets and a future live stream share one readiness path.

## Interface

```ts
interface AudioSource {
  readonly meta: { id: string; mime?: string; durationMs?: number; bytes?: number };
  readonly state: "idle" | "loading" | "ready" | "failed" | "ended";
  load(): Promise<void>;
  getPcm?(): Float32Array | undefined;
  getDecoded?(): unknown;
  dispose(): void;
}
```

## Implementations

| Class | Purpose |
| --- | --- |
| `PreloadedAssetSource` | `fetch → decode → memory cache` path used by the web client |
| `StubLiveSource` | Test double that pulls PCM chunks; stands in for Phase 2 live streaming |

## Readiness handshake

1. Host publishes `asset.load { assetId, url, sha256? }`.
2. Each node fetches/decodes and replies `asset.ready` or `asset.failed`.
3. Server aggregates `asset.readiness { ready[], pending[], failed[] }`.
4. `transport.play` is gated until a threshold of nodes is ready (host may skip slow nodes).
5. Late joiners receive `asset.load` + `transport.state` to catch up.
