import { describe, expect, test } from "bun:test";
import { PreloadedAssetSource, StubLiveSource } from "./AudioSource";

describe("AudioSource", () => {
  test("PreloadedAssetSource loads and reports ready", async () => {
    const src = new PreloadedAssetSource(
      { id: "demo" },
      async () => new ArrayBuffer(8),
      async (buf) => ({
        pcm: new Float32Array(buf.byteLength),
        durationMs: 1000,
      }),
    );
    await src.load();
    expect(src.state).toBe("ready");
    expect(src.meta.bytes).toBe(8);
    expect(src.getPcm()?.length).toBe(8);
  });

  test("StubLiveSource pulls chunks", async () => {
    const stub = new StubLiveSource({ id: "live" }, () => new Float32Array([0.1, 0.2]));
    await stub.load();
    expect(stub.state).toBe("ready");
    const chunk = stub.pullChunk();
    expect(chunk.length).toBe(2);
    expect(stub.getPcm()!.length).toBeGreaterThanOrEqual(2);
  });
});
