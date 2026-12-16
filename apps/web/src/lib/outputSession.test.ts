import { describe, expect, test } from "bun:test";
import { OutputSession, type OutputDeps } from "./outputSession";

function fake(over: Partial<OutputDeps> = {}) {
  const log: string[] = [];
  const deps: OutputDeps = {
    start: async (ids, ms) => void log.push(`start ${ids.join(",")} @${ms}`),
    stop: async () => void log.push("stop"),
    setOffset: async (id, ms) => void log.push(`offset ${id}=${ms}`),
    announce: (ids) => void log.push(`announce ${ids.join(",")}`),
    withdraw: (ids) => void log.push(`withdraw ${ids.join(",")}`),
    setOwned: (ids) => void log.push(`owned ${ids.join(",") || "-"}`),
    ...over,
  };
  return { deps, log };
}

describe("OutputSession", () => {
  test("start plays at the room's playout delay, applies offsets, then publishes ownership", async () => {
    const { deps, log } = fake();
    const s = new OutputSession(deps);
    await s.start(["a", "b"], { a: 40 }, 500);
    expect(log).toEqual(["start a,b @500", "offset a=40", "offset b=0", "owned a,b", "announce a,b"]);
    expect(s.running).toBe(true);
    expect(s.playing).toEqual(["a", "b"]);
  });

  test("if an offset is refused, the started streams are stopped and nothing is published", async () => {
    const { deps, log } = fake({
      setOffset: async () => {
        throw new Error("offset too large");
      },
    });
    const s = new OutputSession(deps);
    await expect(s.start(["a"], { a: 240 }, 250)).rejects.toThrow("offset too large");
    expect(log).toContain("stop");
    expect(log.some((l) => l.startsWith("owned a"))).toBe(false);
    expect(log.some((l) => l.startsWith("announce"))).toBe(false);
    expect(s.running).toBe(false);
  });

  test("a failing room announcement does not undo local playback", async () => {
    const { deps } = fake({
      announce: () => {
        throw new Error("socket closed");
      },
    });
    const s = new OutputSession(deps);
    await s.start(["a"], {}, 250);
    expect(s.running).toBe(true);
  });

  test("stop finishes locally even when withdrawing from the room throws", async () => {
    const { deps, log } = fake({
      withdraw: () => {
        throw new Error("socket closed");
      },
    });
    const s = new OutputSession(deps);
    await s.start(["a"], {}, 250);
    await s.stop();
    expect(s.running).toBe(false);
    expect(s.playing).toEqual([]);
    expect(log.at(-1)).toBe("owned -");
  });

  test("setOffset reaches the app and rejects without side effects when refused", async () => {
    let refuse = false;
    const { deps, log } = fake({
      setOffset: async (id, ms) => {
        if (refuse) throw new Error("too large");
        log.push(`offset ${id}=${ms}`);
      },
    });
    const s = new OutputSession(deps);
    await s.start(["a"], {}, 250);
    await s.setOffset("a", 30);
    refuse = true;
    await expect(s.setOffset("a", 240)).rejects.toThrow("too large");
    expect(log.filter((l) => l === "offset a=30").length).toBe(1);
  });

  test("disposing while the start is still pending stops the streams and publishes nothing", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { deps, log } = fake({
      start: async (ids) => {
        log.push(`start ${ids.join(",")}`);
        await gate;
      },
    });
    const s = new OutputSession(deps);
    const p = s.start(["a"], {}, 250);
    await new Promise((r) => setTimeout(r, 0)); // the app is now busy opening the stream
    s.dispose();
    release();
    await p;
    expect(log).toContain("stop");
    expect(log.some((l) => l.startsWith("owned a"))).toBe(false);
    expect(log.some((l) => l.startsWith("announce"))).toBe(false);
    expect(s.running).toBe(false);
  });

  test("a stale stop cannot kill a session started after it", async () => {
    const { deps, log } = fake();
    const s = new OutputSession(deps);
    await s.start(["a"], {}, 250);
    const stopping = s.stop();
    const starting = s.start(["b"], {}, 250);
    await Promise.all([stopping, starting]);
    expect(s.running).toBe(true);
    expect(s.playing).toEqual(["b"]);
    expect(log.lastIndexOf("stop")).toBeLessThan(log.lastIndexOf("start b @250"));
  });

  test("a new playout delay restarts the same speakers with their offsets", async () => {
    const { deps, log } = fake();
    const s = new OutputSession(deps);
    await s.start(["a"], { a: 20 }, 250);
    log.length = 0;
    await s.setPlayout(500, { a: 20 });
    expect(log).toEqual(["start a @500", "offset a=20", "owned a"]);
    expect(s.running).toBe(true);
  });

  test("reannounce sends the current speakers to the room, and is a no-op when stopped", async () => {
    const { deps, log } = fake();
    const s = new OutputSession(deps);
    s.reannounce();
    expect(log).toEqual([]);
    await s.start(["a"], {}, 250);
    log.length = 0;
    s.reannounce();
    expect(log).toEqual(["announce a"]);
  });
});
