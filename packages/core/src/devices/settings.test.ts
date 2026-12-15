import { describe, expect, test } from "bun:test";
import { defaultDeviceSettings, effectiveGate } from "./settings";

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
