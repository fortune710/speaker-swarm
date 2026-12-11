import { describe, expect, test } from "bun:test";
import { CORE_SMOKE, coreSmoke, PROTOCOL_VERSION, can } from "./index";

describe("core smoke", () => {
  test("exports smoke marker", () => {
    expect(coreSmoke()).toBe(CORE_SMOKE);
    expect(PROTOCOL_VERSION).toBe(1);
  });

  test("host can transport.play; node cannot", () => {
    expect(can("host", "transport.play")).toBe(true);
    expect(can("node", "transport.play")).toBe(false);
    expect(can("controller", "transport.play")).toBe(false);
  });
});
