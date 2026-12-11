import { describe, expect, test } from "bun:test";
import { coreSmoke } from "@swarm/core";

describe("web smoke", () => {
  test("imports @swarm/core", () => {
    expect(coreSmoke()).toBe("swarm-core-ok");
  });
});
