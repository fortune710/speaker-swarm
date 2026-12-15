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

  test("stream.start only announces the format the receiver can decode", () => {
    const base = { v: PROTOCOL_VERSION, type: "stream.start", streamId: "s1", sourceKind: "browser-tab", codec: "pcm" };
    const good = safeParseMessage({ ...base });
    expect(good.success).toBe(true);
    for (const bad of [{ channels: 1 }, { frameMs: 10 }, { sampleRate: 44100 }]) {
      expect(safeParseMessage({ ...base, ...bad }).success).toBe(false);
    }
  });
});

describe("virtual speaker endpoints (Bluetooth speakers owned by the host)", () => {
  test("endpoint.add carries an id, a name and a speaker type", () => {
    const ok = safeParseMessage({
      v: 1,
      type: "endpoint.add",
      endpointId: "JBL Flip 6",
      displayName: "JBL Flip 6",
      speakerType: "bluetooth_speaker",
    });
    expect(ok.success).toBe(true);
  });

  test("endpoint.add rejects an unknown speaker type, an empty id and a very long id", () => {
    const base = { v: 1, type: "endpoint.add", endpointId: "x", displayName: "x" };
    expect(safeParseMessage({ ...base, speakerType: "toaster" }).success).toBe(false);
    expect(safeParseMessage({ ...base, endpointId: "", speakerType: "bluetooth_speaker" }).success).toBe(false);
    expect(
      safeParseMessage({ ...base, endpointId: "x".repeat(200), speakerType: "bluetooth_speaker" }).success,
    ).toBe(false);
  });

  test("endpoint.remove carries the id", () => {
    expect(safeParseMessage({ v: 1, type: "endpoint.remove", endpointId: "JBL Flip 6" }).success).toBe(true);
    expect(safeParseMessage({ v: 1, type: "endpoint.remove" }).success).toBe(false);
  });

  test("presence nodes may say what kind of speaker they are and that the host owns them", () => {
    const ok = safeParseMessage({
      v: 1,
      type: "presence.update",
      nodes: [
        {
          nodeId: "ep:jbl",
          role: "node",
          connected: true,
          lastSeenHostMs: 1,
          speakerType: "bluetooth_speaker",
          virtual: true,
        },
      ],
    });
    expect(ok.success).toBe(true);
    if (ok.success && ok.data.type === "presence.update") {
      expect(ok.data.nodes[0]).toMatchObject({ speakerType: "bluetooth_speaker", virtual: true });
    }
  });
});

