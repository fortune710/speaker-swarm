/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { createScanGate } from "./scanGate";

const LINK = "https://swarm.example.com/join?c=ABCD&t=tok";

describe("createScanGate", () => {
  test("accepts the first valid join link", () => {
    const gate = createScanGate();
    expect(gate.accept(LINK)).toEqual({
      code: "ABCD",
      joinToken: "tok",
      origin: "https://swarm.example.com",
    });
  });

  test("accepts a QR that holds just a room code", () => {
    expect(createScanGate().accept("wxyz")).toEqual({ code: "WXYZ" });
  });

  test("ignores the camera re-reporting the same code (only fires once)", () => {
    const gate = createScanGate();
    expect(gate.accept(LINK)).not.toBeNull();
    expect(gate.accept(LINK)).toBeNull();
    expect(gate.accept(LINK)).toBeNull();
  });

  test("ignores unrelated QR codes and keeps listening", () => {
    const gate = createScanGate();
    expect(gate.accept("https://example.com/menu")).toBeNull();
    expect(gate.accept("WIFI:S:home;T:WPA;P:secret;;")).toBeNull();
    expect(gate.accept(LINK)).not.toBeNull();
  });

  test("reports an unrelated code once so the UI can hint, then stays quiet", () => {
    const gate = createScanGate();
    expect(gate.rejected("https://example.com/menu")).toBe(true);
    expect(gate.rejected("https://example.com/menu")).toBe(false);
    expect(gate.rejected("something else")).toBe(true);
  });

  test("reset allows scanning again, e.g. after a failed join", () => {
    const gate = createScanGate();
    expect(gate.accept(LINK)).not.toBeNull();
    gate.reset();
    expect(gate.accept(LINK)).not.toBeNull();
  });

  test("a different valid code is accepted after the first is locked in", () => {
    const gate = createScanGate();
    expect(gate.accept(LINK)).not.toBeNull();
    expect(gate.accept("https://swarm.example.com/join?c=WXYZ")).toBeNull();
    gate.reset();
    expect(gate.accept("https://swarm.example.com/join?c=WXYZ")?.code).toBe("WXYZ");
  });
});
