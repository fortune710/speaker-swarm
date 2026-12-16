import { describe, expect, test } from "bun:test";
import { defaultDeviceSettings, effectiveGate, gateFromState } from "./settings";

describe("effectiveGate", () => {
  test("untouched device plays at full gain", () => {
    expect(effectiveGate("a", {}, [])).toBe(1);
    expect(defaultDeviceSettings()).toEqual({ muted: false, levelGain: 1 });
  });

  test("muted device is silent", () => {
    expect(effectiveGate("a", { a: { muted: true } }, [])).toBe(0);
  });

  test("when someone is soloed, everyone else is silent", () => {
    expect(effectiveGate("a", {}, ["b"])).toBe(0);
    expect(effectiveGate("b", {}, ["b"])).toBe(1);
  });

  test("several soloed devices all play", () => {
    expect(effectiveGate("a", {}, ["a", "b"])).toBe(1);
    expect(effectiveGate("b", {}, ["a", "b"])).toBe(1);
    expect(effectiveGate("c", {}, ["a", "b"])).toBe(0);
  });

  test("mute beats solo on the same device", () => {
    expect(effectiveGate("a", { a: { muted: true } }, ["a"])).toBe(0);
  });

  test("level-match gain scales an audible device", () => {
    expect(effectiveGate("a", { a: { levelGain: 0.5 } }, [])).toBe(0.5);
    expect(effectiveGate("a", { a: { levelGain: 0.5 } }, ["b"])).toBe(0);
  });
});

describe("gateFromState", () => {
  const states = [
    { nodeId: "a", muted: false, solo: false, levelGain: 1 },
    { nodeId: "b", muted: true, solo: false, levelGain: 1 },
    { nodeId: "c", muted: false, solo: false, levelGain: 0.5 },
  ];

  test("reads this device's gate out of a device.state list", () => {
    expect(gateFromState("a", states)).toBe(1);
    expect(gateFromState("b", states)).toBe(0);
    expect(gateFromState("c", states)).toBe(0.5);
  });

  test("a soloed device silences everyone else", () => {
    const soloed = states.map((s) => (s.nodeId === "c" ? { ...s, solo: true } : s));
    expect(gateFromState("a", soloed)).toBe(0);
    expect(gateFromState("c", soloed)).toBe(0.5);
  });

  test("an unknown device is left at full gain unless someone is soloed", () => {
    expect(gateFromState("zzz", states)).toBe(1);
    expect(gateFromState("zzz", states.map((s) => ({ ...s, solo: s.nodeId === "a" })))).toBe(0);
  });
});
