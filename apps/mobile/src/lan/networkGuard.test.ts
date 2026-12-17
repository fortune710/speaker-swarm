/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { isPrivateAddr, NetworkGuard } from "./networkGuard";

// Same fixtures as the desktop relay's `discovery_local_only.rs`.
describe("isPrivateAddr", () => {
  test("loopback, link-local and private ranges are local", () => {
    for (const ok of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "172.31.255.1", "192.168.0.1", "169.254.1.1", "::1", "fd00::1", "fe80::1"]) {
      expect(isPrivateAddr(ok)).toBe(true);
    }
  });

  test("public addresses are not", () => {
    for (const bad of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "172.15.0.1", "100.64.0.1", "2001:4860:4860::8888"]) {
      expect(isPrivateAddr(bad)).toBe(false);
    }
  });

  test("garbage is not private", () => {
    for (const bad of ["", "999.1.1.1", "192.168.1", "a.b.c.d", "192.168.1.1.1"]) {
      expect(isPrivateAddr(bad)).toBe(false);
    }
  });
});

describe("NetworkGuard", () => {
  test("local-only blocks every public dial and allows LAN, loopback, .local and localhost", () => {
    const g = NetworkGuard.localOnly();
    expect(() => g.checkUrl("ws://192.168.1.5:8787/ws")).not.toThrow();
    expect(() => g.checkUrl("wss://10.0.0.2:4443/ws")).not.toThrow();
    expect(() => g.checkUrl("ws://localhost:1/ws")).not.toThrow();
    expect(() => g.checkUrl("ws://swarm-ab2c.local:8787/ws")).not.toThrow();
    expect(() => g.checkUrl("ws://[fe80::1]:8787/ws")).not.toThrow();
    expect(() => g.checkUrl("wss://8.8.8.8/ws")).toThrow(/local-only/);
    expect(() => g.checkUrl("wss://swarm.example.com/ws")).toThrow(/local-only/);
  });

  test("unrestricted allows anything", () => {
    expect(() => NetworkGuard.unrestricted().checkUrl("wss://swarm.example.com/ws")).not.toThrow();
  });

  test("a URL that cannot be parsed is refused in local-only mode", () => {
    expect(() => NetworkGuard.localOnly().checkUrl("not a url")).toThrow();
  });
});
