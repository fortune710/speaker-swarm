import { describe, expect, test } from "bun:test";
import { computeLevelGains, type LevelObservation } from "./normalize";

const positions = {
  a: { x: 0, y: 0 },
  b: { x: 3, y: 0 },
  c: { x: 0, y: 4 },
  d: { x: 3, y: 4 },
  e: { x: 1.5, y: 2 },
};

/** What each receiver's mic would report: source level at 1 m, minus inverse-distance spreading. */
function simulate(
  sourceDb: Record<string, number>,
  micBiasDb: Record<string, number> = {},
): LevelObservation[] {
  const ids = Object.keys(sourceDb);
  const out: LevelObservation[] = [];
  for (const e of ids) {
    for (const r of ids) {
      if (e === r) continue;
      const p = positions[e as keyof typeof positions];
      const q = positions[r as keyof typeof positions];
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      out.push({
        emitterNodeId: e,
        receiverNodeId: r,
        levelDb: sourceDb[e]! - 20 * Math.log10(d) + (micBiasDb[r] ?? 0),
      });
    }
  }
  return out;
}

const db = (g: number) => 20 * Math.log10(g);

describe("computeLevelGains (Match volumes)", () => {
  test("brings 5 mixed devices within ±3 dB of each other, whatever their distances", () => {
    const sourceDb = { a: 6, b: 0, c: -3, d: 10, e: 2 };
    const gains = computeLevelGains(simulate(sourceDb), positions);
    const after = Object.keys(sourceDb).map((id) => sourceDb[id as keyof typeof sourceDb] + db(gains[id] ?? 1));
    expect(Math.max(...after) - Math.min(...after)).toBeLessThanOrEqual(3);
  });

  test("only ever turns devices down: no gain above 1, and the quietest is left alone", () => {
    const gains = computeLevelGains(simulate({ a: 6, b: 0, c: 3 }), positions);
    for (const g of Object.values(gains)) expect(g).toBeLessThanOrEqual(1);
    expect(gains.b).toBeCloseTo(1, 6);
    expect(db(gains.a!)).toBeCloseTo(-6, 1);
  });

  test("a constant microphone bias does not change the result", () => {
    const sourceDb = { a: 6, b: 0, c: 3, d: 0 };
    const plain = computeLevelGains(simulate(sourceDb), positions);
    const biased = computeLevelGains(simulate(sourceDb, { a: 5, b: 5, c: 5, d: 5 }), positions);
    for (const id of Object.keys(sourceDb)) expect(biased[id]).toBeCloseTo(plain[id]!, 6);
  });

  test("never cuts more than the limit (default 18 dB)", () => {
    const gains = computeLevelGains(simulate({ a: 40, b: 0, c: 0 }), positions);
    expect(db(gains.a!)).toBeCloseTo(-18, 1);
    const gentler = computeLevelGains(simulate({ a: 40, b: 0, c: 0 }), positions, { maxCutDb: 9 });
    expect(db(gentler.a!)).toBeCloseTo(-9, 1);
  });

  test("a device hearing itself (loopback) says nothing about its loudness in the room", () => {
    const obs = simulate({ a: 0, b: 0 });
    obs.push({ emitterNodeId: "a", receiverNodeId: "a", levelDb: 60 });
    const gains = computeLevelGains(obs, positions);
    expect(gains.a).toBeCloseTo(1, 6);
  });

  test("devices without a known position are skipped, not guessed", () => {
    const obs = [...simulate({ a: 6, b: 0 }), { emitterNodeId: "ghost", receiverNodeId: "a", levelDb: 99 }];
    const gains = computeLevelGains(obs, positions);
    expect(gains.ghost).toBeUndefined();
  });

  test("nothing measured, nothing changed", () => {
    expect(computeLevelGains([], positions)).toEqual({});
  });
});
