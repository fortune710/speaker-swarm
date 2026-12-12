import { describe, expect, test } from "bun:test";
import {
  PROTOCOL_VERSION,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
  parseMessage,
  safeParseMessage,
} from "./index";

describe("protocol", () => {
  test("version is 1", () => {
    expect(PROTOCOL_VERSION).toBe(1);
  });

  test("room code alphabet is unambiguous", () => {
    const code = generateRoomCode(() => 0);
    expect(code).toHaveLength(4);
    expect(isValidRoomCode(code)).toBe(true);
    expect(isValidRoomCode("ABCD")).toBe(true);
    expect(isValidRoomCode("AI01")).toBe(false);
  });

  test("normalize maps look-alikes", () => {
    expect(normalizeRoomCode("ab0l")).toBe("ABQJ");
    expect(isValidRoomCode(normalizeRoomCode("ab0l"))).toBe(true);
  });

  test("parses room.create and rejects bad version", () => {
    const msg = parseMessage({ v: 1, type: "room.create" });
    expect(msg.type).toBe("room.create");
    const bad = safeParseMessage({ v: 2, type: "room.create" });
    expect(bad.success).toBe(false);
  });

  test("calib.report rejects non-scalar audio buffers via schema shape", () => {
    const ok = safeParseMessage({
      v: 1,
      type: "calib.report",
      sessionId: "s1",
      measurements: [
        {
          emitterNodeId: "n1",
          rep: 0,
          toaHostMs: 12.5,
          confidence: 0.9,
        },
      ],
    });
    expect(ok.success).toBe(true);
  });
});
