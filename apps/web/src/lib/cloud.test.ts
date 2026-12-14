import { describe, expect, test } from "bun:test";
import { resolveCloudBase } from "./cloud";

const loc = (protocol: string, host: string) => ({ protocol, host });

describe("resolveCloudBase", () => {
  test("a browser uses the page's own origin (the server serves the page and /ws)", () => {
    const b = resolveCloudBase({ isTauri: false, location: loc("https:", "swarm.example.com") });
    expect(b).toEqual({ httpOrigin: "https://swarm.example.com", wsUrl: "wss://swarm.example.com/ws" });
  });

  test("dev over http keeps ws and the dev host", () => {
    const b = resolveCloudBase({ isTauri: false, location: loc("http:", "localhost:5173") });
    expect(b.wsUrl).toBe("ws://localhost:5173/ws");
  });

  test("a packaged desktop app uses the configured public host, not tauri://localhost", () => {
    const b = resolveCloudBase({
      isTauri: true,
      siteAddress: "swarm.example.com",
      location: loc("tauri:", "localhost"),
    });
    expect(b).toEqual({ httpOrigin: "https://swarm.example.com", wsUrl: "wss://swarm.example.com/ws" });
  });

  test("on Windows the packaged origin is http://tauri.localhost: still the public host", () => {
    const b = resolveCloudBase({
      isTauri: true,
      siteAddress: "swarm.example.com",
      location: loc("http:", "tauri.localhost"),
    });
    expect(b.wsUrl).toBe("wss://swarm.example.com/ws");
  });

  test("tauri dev without a configured host keeps the dev server (its proxy serves /ws)", () => {
    const b = resolveCloudBase({ isTauri: true, location: loc("http:", "localhost:5173") });
    expect(b.wsUrl).toBe("ws://localhost:5173/ws");
  });

  test("a web build ignores the desktop host setting", () => {
    const b = resolveCloudBase({
      isTauri: false,
      siteAddress: "swarm.example.com",
      location: loc("https:", "other.example.org"),
    });
    expect(b.wsUrl).toBe("wss://other.example.org/ws");
  });

  test("rejects a value that is not a bare hostname", () => {
    for (const bad of ["https://swarm.example.com", "swarm.example.com/path", "a b", ""]) {
      expect(() =>
        resolveCloudBase({ isTauri: true, siteAddress: bad || "  ", location: loc("tauri:", "localhost") }),
      ).toThrow(/SITE_ADDRESS/);
    }
  });
});
