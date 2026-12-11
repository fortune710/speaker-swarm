# Asset Blob Store

`POST /rooms/:code/assets` streams the request body to disk in chunks. The server never calls `req.arrayBuffer()` for the full upload, so large audio files do not spike VPS RAM.

## Interface

```ts
interface AssetBlobStore {
  writeFromStream(opts: {
    roomCode: string;
    assetId: string;
    body: ReadableStream<Uint8Array>;
    maxBytes: number;
  }): Promise<AssetWriteResult | AssetWriteError>;

  open(path: string): BunFile;
  delete(path: string): Promise<void>;
}
```

## Default: `DiskAssetBlobStore`

- Writes to `{ASSET_DIR}/{roomCode}/{assetId}.partial`
- Incrementally updates `sha256` via `createHash('sha256')`
- Enforces `MAX_ASSET_BYTES` on the fly; on overflow returns **413** and unlinks the partial
- On success, renames `.partial` → final path and records metadata in `StateStore`

## Extension: S3 / R2

Implement `AssetBlobStore` with multipart upload or **presigned PUT URLs**:

1. Host requests an upload slot from the signaling server.
2. Server returns a short-lived presigned URL + `assetId`.
3. Client uploads directly to object storage (bytes never transit the VPS).
4. Client confirms with `sha256` / `bytes`; server stores metadata only via `StateStore.putAsset`.

Wire the implementation in `createAssetBlobStore()` (or inject via `startServer({ blobStore })`) when object storage credentials are present.
