import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@swarm/core";
import { DiskAssetBlobStore } from "./assets/blobStore";
import { saveRoomAsset } from "./assets";
import { loadConfig } from "./config";
import { startServer, type SwarmServer } from "./index";
import { Room } from "./Room";

function tinyWav(bytes = 256): Uint8Array {
  // Minimal RIFF/WAVE header + silence payload (valid enough for MIME tests)
  const buf = new Uint8Array(Math.max(44, bytes));
  const view = new DataView(buf.buffer);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, bytes - 8, true);
  buf.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8); // WAVEfmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 44100, true);
  view.setUint32(28, 44100 * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  buf.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, bytes - 44, true);
  return buf;
}

function streamOf(data: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      const chunkSize = 64;
      for (let i = 0; i < data.byteLength; i += chunkSize) {
        controller.enqueue(data.subarray(i, Math.min(i + chunkSize, data.byteLength)));
      }
      controller.close();
    },
  });
}

describe("streamed asset uploads", () => {
  let server: SwarmServer;
  let assetDir: string;
  const hostSockets: WebSocket[] = [];

  beforeAll(async () => {
    assetDir = await mkdtemp(join(tmpdir(), "swarm-assets-"));
    server = await startServer({
      port: 0,
      resumeGraceMs: 500,
      idleTimeoutMs: 60_000,
      assetDir,
      maxAssetBytes: 1024,
    });
  });

  afterAll(async () => {
    for (const ws of hostSockets) ws.close();
    server.stop();
    await rm(assetDir, { recursive: true, force: true });
  });

  async function createHostRoom(): Promise<{
    code: string;
    nodeId: string;
    resumeToken: string;
  }> {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise<void>((r) => ws.addEventListener("open", () => r()));
    const created = await new Promise<{
      code: string;
      nodeId: string;
      resumeToken: string;
    }>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout")), 2000);
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data)) as {
          type: string;
          code?: string;
          nodeId?: string;
          resumeToken?: string;
        };
        if (msg.type === "room.created" && msg.code && msg.nodeId && msg.resumeToken) {
          clearTimeout(t);
          resolve({
            code: msg.code,
            nodeId: msg.nodeId,
            resumeToken: msg.resumeToken,
          });
        }
      });
      ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "room.create" }));
    });
    // Keep host socket open so room stays alive for upload
    hostSockets.push(ws);
    return created;
  }

  test("valid audio upload writes SHA-256 and bytes on disk", async () => {
    const host = await createHostRoom();
    const payload = tinyWav(512);
    const expectedSha = createHash("sha256").update(payload).digest("hex");

    const res = await fetch(`http://127.0.0.1:${server.port}/rooms/${host.code}/assets`, {
      method: "POST",
      headers: {
        "Content-Type": "audio/wav",
        "x-swarm-node-id": host.nodeId,
        "x-swarm-resume-token": host.resumeToken,
      },
      body: payload,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      assetId: string;
      sha256: string;
      bytes: number;
    };
    expect(body.sha256).toBe(expectedSha);
    expect(body.bytes).toBe(payload.byteLength);

    const onDisk = await readFile(join(assetDir, host.code, body.assetId));
    expect(onDisk.byteLength).toBe(payload.byteLength);
    expect(createHash("sha256").update(onDisk).digest("hex")).toBe(expectedSha);

    // No leftover .partial files
    const files = await readdir(join(assetDir, host.code));
    expect(files.some((f) => f.endsWith(".partial"))).toBe(false);
  });

  test("oversized upload returns 413 and cleans partial file", async () => {
    const host = await createHostRoom();
    const payload = tinyWav(2048); // > maxAssetBytes 1024

    const res = await fetch(`http://127.0.0.1:${server.port}/rooms/${host.code}/assets`, {
      method: "POST",
      headers: {
        "Content-Type": "audio/wav",
        "x-swarm-node-id": host.nodeId,
        "x-swarm-resume-token": host.resumeToken,
      },
      body: payload,
    });
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("byte cap");

    const dir = join(assetDir, host.code);
    let files: string[] = [];
    try {
      files = await readdir(dir);
    } catch {
      files = [];
    }
    expect(files.some((f) => f.endsWith(".partial"))).toBe(false);
    // No completed asset files either
    expect(files.filter((f) => !f.endsWith(".partial"))).toHaveLength(0);
  });
});

describe("DiskAssetBlobStore unit", () => {
  test("saveRoomAsset streams without arrayBuffer and records metadata", async () => {
    const dir = await mkdtemp(join(tmpdir(), "swarm-blob-"));
    try {
      const config = {
        ...loadConfig(),
        assetDir: dir,
        maxAssetBytes: 10_000,
        assetTtlMs: 60_000,
      };
      const room = new Room({
        code: "BLOB",
        joinToken: "t",
        maxNodes: 10,
        resumeGraceMs: 1000,
        idleTimeoutMs: 60_000,
      });
      const blobStore = new DiskAssetBlobStore(dir);
      const data = tinyWav(300);
      const result = await saveRoomAsset(
        room,
        config,
        streamOf(data),
        "audio/wav",
        blobStore,
      );
      expect("error" in result).toBe(false);
      if ("error" in result) return;
      expect(result.bytes).toBe(data.byteLength);
      expect(result.sha256).toBe(createHash("sha256").update(data).digest("hex"));
      const disk = await readFile(result.path);
      expect([...disk]).toEqual([...data]);
      expect(room.assets.get(result.assetId)?.sha256).toBe(result.sha256);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
