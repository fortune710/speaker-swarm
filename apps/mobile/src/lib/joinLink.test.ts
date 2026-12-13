/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import {
  originForSignalingUrl,
  parseJoinInput,
  resolveAssetUrl,
  signalingUrlForOrigin,
} from "./joinLink";

describe("parseJoinInput", () => {
  test("accepts a bare code in any case", () => {
    expect(parseJoinInput("abcd")).toEqual({ code: "ABCD" });
    expect(parseJoinInput("  K7mP ")).toEqual({ code: "K7MP" });
  });

  test("maps look-alike characters like the web app", () => {
    // 0/O -> Q, 1/I/L -> J
    expect(parseJoinInput("A0B1")).toEqual({ code: "AQBJ" });
  });

  test("parses a join link with token and origin", () => {
    expect(parseJoinInput("https://swarm.example.com/join?c=abcd&t=tok123")).toEqual({
      code: "ABCD",
      joinToken: "tok123",
      origin: "https://swarm.example.com",
    });
  });

  test("keeps the port for local relay links", () => {
    expect(parseJoinInput("http://192.168.1.20:8787/join?c=ABCD")?.origin).toBe(
      "http://192.168.1.20:8787",
    );
  });

  test("rejects empty, short, long and unrelated input", () => {
    expect(parseJoinInput("")).toBeNull();
    expect(parseJoinInput("abc")).toBeNull();
    expect(parseJoinInput("abcde")).toBeNull();
    expect(parseJoinInput("https://example.com/join")).toBeNull();
    expect(parseJoinInput("https://example.com/join?c=zzzz9")).toBeNull();
    expect(parseJoinInput("hello world")).toBeNull();
  });
});

describe("signalingUrlForOrigin", () => {
  test("maps http(s) to ws(s) with the /ws path", () => {
    expect(signalingUrlForOrigin("https://swarm.example.com")).toBe("wss://swarm.example.com/ws");
    expect(signalingUrlForOrigin("http://192.168.1.20:8787")).toBe("ws://192.168.1.20:8787/ws");
  });
});

describe("originForSignalingUrl and resolveAssetUrl", () => {
  test("maps ws and wss signaling URLs back to http(s) origins", () => {
    expect(originForSignalingUrl("ws://10.0.0.5:3001/ws")).toBe("http://10.0.0.5:3001");
    expect(originForSignalingUrl("wss://swarm.example.com/ws")).toBe("https://swarm.example.com");
  });

  test("returns undefined for a missing or invalid URL", () => {
    expect(originForSignalingUrl(undefined)).toBeUndefined();
    expect(originForSignalingUrl("not a url")).toBeUndefined();
  });

  test("resolves a relative asset path against the server origin", () => {
    expect(resolveAssetUrl("/rooms/ABCD/assets/a1", "http://10.0.0.5:3001")).toBe(
      "http://10.0.0.5:3001/rooms/ABCD/assets/a1",
    );
  });

  test("leaves absolute URLs alone", () => {
    expect(resolveAssetUrl("https://cdn.example.com/a.wav", "http://10.0.0.5:3001")).toBe(
      "https://cdn.example.com/a.wav",
    );
  });

  test("without an origin a relative URL cannot be resolved", () => {
    expect(resolveAssetUrl("/rooms/ABCD/assets/a1", undefined)).toBeNull();
  });
});
