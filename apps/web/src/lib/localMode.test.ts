import { describe, expect, test } from "bun:test";
import { buildJoinUrl, canUseLocalMode, describeRoomClosed, resolveSignalingUrl } from "./localMode";

const loc = { protocol: "https:", host: "swarm.example.com" };

describe("canUseLocalMode", () => {
  test("only desktop OSes inside Tauri", () => {
    expect(canUseLocalMode({ isTauri: true, os: "macos" })).toBe(true);
    expect(canUseLocalMode({ isTauri: true, os: "windows" })).toBe(true);
    expect(canUseLocalMode({ isTauri: true, os: "linux" })).toBe(true);
    expect(canUseLocalMode({ isTauri: false, os: "macos" })).toBe(false);
    expect(canUseLocalMode({ isTauri: true, os: "ios" })).toBe(false);
    expect(canUseLocalMode({ isTauri: true, os: "android" })).toBe(false);
  });
});

describe("resolveSignalingUrl", () => {
  test("cloud mode uses the page origin", () => {
    expect(resolveSignalingUrl({ localMode: false, location: loc })).toBe("wss://swarm.example.com/ws");
  });
  test("local mode uses the LAN relay and never the cloud host", () => {
    const url = resolveSignalingUrl({ localMode: true, relayOrigin: "https://192.168.1.20:8443", location: loc });
    expect(url).toBe("wss://192.168.1.20:8443/ws");
    expect(url).not.toContain("swarm.example.com");
  });
  test("local mode with no relay running refuses to fall back to cloud", () => {
    expect(() => resolveSignalingUrl({ localMode: true, location: loc })).toThrow(/relay/i);
  });
});

describe("buildJoinUrl (QR / invite)", () => {
  test("cloud mode uses the page origin", () => {
    expect(
      buildJoinUrl({ code: "ABCD", joinToken: "tok", localMode: false, locationOrigin: "https://swarm.example.com" }),
    ).toBe("https://swarm.example.com/join?c=ABCD&t=tok");
  });
  test("local mode uses the LAN origin so a phone with no internet can join", () => {
    expect(
      buildJoinUrl({
        code: "ABCD",
        localMode: true,
        relayOrigin: "https://192.168.1.20:8443",
        locationOrigin: "tauri://localhost",
      }),
    ).toBe("https://192.168.1.20:8443/join?c=ABCD");
  });
});

describe("describeRoomClosed", () => {
  test("host leaving is explained in local mode", () => {
    expect(describeRoomClosed("host_left", true)).toMatch(/local network/i);
  });
  test("idle close", () => {
    expect(describeRoomClosed("idle", false)).toMatch(/idle/i);
  });
});
