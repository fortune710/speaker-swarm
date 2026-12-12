import { describe, expect, test } from "bun:test";
import { coreSmoke, renderChirp, defaultChirpSpec, MatchedFilter } from "@swarm/core";

describe("worklet/core smoke", () => {
  test("core imports cleanly for worklet bundle path", () => {
    expect(coreSmoke()).toBe("swarm-core-ok");
    const tpl = renderChirp(defaultChirpSpec(), 48000);
    const mf = new MatchedFilter(tpl);
    expect(mf.getHop()).toBeGreaterThan(0);
  });
});
