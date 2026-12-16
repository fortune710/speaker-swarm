import { describe, expect, test } from "bun:test";
import { EnergySender } from "./EnergySender";

function setup() {
  const sent: Array<Record<string, unknown>> = [];
  let clock = 0;
  const sender = new EnergySender((m) => sent.push(m), 48_000, () => clock);
  return { sender, sent, advance: (ms: number) => (clock += ms) };
}

const loud = () => new Float32Array(960).map((_, i) => Math.sin(i / 3) * 0.5);

describe("EnergySender", () => {
  test("sends a few small scalar messages a second, never raw audio", () => {
    const { sender, sent, advance } = setup();
    for (let i = 0; i < 100; i++) {
      sender.feed(loud());
      advance(20);
    }
    // 2 s of audio at ~15/s
    expect(sent.length).toBeGreaterThanOrEqual(24);
    expect(sent.length).toBeLessThanOrEqual(36);
    for (const m of sent) {
      expect(m.type).toBe("audio.energy");
      expect(Object.keys(m).sort()).toEqual(["beat", "beatCount", "level", "type"]);
      expect(typeof m.level).toBe("number");
    }
  });

  test("a beat is never lost to the rate limit", () => {
    const { sender, sent, advance } = setup();
    // quiet, then a loud burst between two scheduled sends
    for (let i = 0; i < 60; i++) {
      sender.feed(new Float32Array(960));
      advance(20);
    }
    sender.feed(new Float32Array(960).fill(0.9));
    advance(5);
    sender.feed(new Float32Array(960).fill(0.9));
    advance(5);
    sender.feed(new Float32Array(960));
    advance(100);
    sender.feed(new Float32Array(960));
    const last = sent[sent.length - 1]!;
    expect(last.beatCount).toBeGreaterThanOrEqual(1);
  });

  test("stop() sends a final calm message so the room settles", () => {
    const { sender, sent, advance } = setup();
    for (let i = 0; i < 20; i++) {
      sender.feed(loud());
      advance(20);
    }
    sender.stop();
    const last = sent[sent.length - 1]!;
    expect(last.level).toBe(0);
  });

  test("a send failure (room connection down) does not throw into the audio path", () => {
    const sender = new EnergySender(() => {
      throw new Error("offline");
    }, 48_000, () => 0);
    expect(() => sender.feed(loud())).not.toThrow();
  });
});
