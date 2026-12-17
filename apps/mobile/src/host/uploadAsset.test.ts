/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { uploadAsset } from "./uploadAsset";

function setup(response: { ok: boolean; status?: number; json: unknown }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    if (url.startsWith("file://")) return { blob: async () => new Blob(["abc"]) } as Response;
    return { ok: response.ok, status: response.status ?? 200, json: async () => response.json } as Response;
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

const base = {
  origin: "http://192.168.1.5:8787",
  code: "AB2C",
  nodeId: "n1",
  resumeToken: "tok",
  file: { uri: "file:///a.mp3", mime: "audio/mpeg" },
};

describe("uploadAsset", () => {
  test("posts the file as the host, with the host's credentials as headers", async () => {
    const s = setup({ ok: true, json: { assetId: "as1", sha256: "x", bytes: 3, url: "/rooms/AB2C/assets/as1" } });
    const r = await uploadAsset({ ...base, fetchFn: s.fetchFn });
    expect(r).toEqual({ assetId: "as1" });
    const post = s.calls[1]!;
    expect(post.url).toBe("http://192.168.1.5:8787/rooms/AB2C/assets");
    expect(post.init.method).toBe("POST");
    expect(post.init.headers).toEqual({
      "content-type": "audio/mpeg",
      "x-swarm-node-id": "n1",
      "x-swarm-resume-token": "tok",
    });
  });

  test("a rejected upload says why", async () => {
    const s = setup({ ok: false, status: 403, json: { error: "FORBIDDEN" } });
    await expect(uploadAsset({ ...base, fetchFn: s.fetchFn })).rejects.toThrow(/FORBIDDEN/);
  });

  test("a response without an asset id is an error", async () => {
    const s = setup({ ok: true, json: {} });
    await expect(uploadAsset({ ...base, fetchFn: s.fetchFn })).rejects.toThrow(/asset/i);
  });

  test("a network failure surfaces as an error", async () => {
    const fetchFn = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(uploadAsset({ ...base, fetchFn })).rejects.toThrow("offline");
  });
});
