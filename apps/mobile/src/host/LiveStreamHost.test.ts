import { describe, expect, test } from "bun:test";
import { decodeFramePacket, encodePcm16Payload } from "@swarm/core/stream";
import { LiveStreamHost, type HostTransport } from "./LiveStreamHost";

function setup() {
  const json: Record<string, unknown>[] = [];
  const bin: Uint8Array[] = [];
  const t: HostTransport = { sendJson: (m) => json.push(m), sendBinary: (d) => bin.push(d) };
  let n = 0;
  const host = new LiveStreamHost({ transport: t, encoder: { encode: encodePcm16Payload }, newId: () => `s${++n}` });
  return { host, json, bin };
}
const tone = (frames: number) => new Float32Array(frames * 2).fill(0.25);

describe("LiveStreamHost", () => {
  test("begin announces the stream with the documented default delay", () => {
    const { host, json } = setup();
    host.begin("browser-tab");
    expect(json).toEqual([
      expect.objectContaining({ type: "stream.start", streamId: "s1", sourceKind: "browser-tab", codec: "pcm", playoutDelayMs: 250, frameMs: 20, sampleRate: 48000, channels: 2 }),
    ]);
    expect(host.streamId).toBe("s1");
  });

  test("samples become decodable binary frames with host timestamps", () => {
    const { host, bin } = setup();
    host.begin("system-audio");
    host.pushSamples(tone(2000), 5000);
    expect(bin.length).toBe(2);
    const p = decodeFramePacket(bin[1]!);
    expect(p.seq).toBe(1);
    expect(Math.abs(p.captureHostMs - 5020)).toBeLessThan(1e-6);
  });

  test("audio before begin or after end is dropped, not sent", () => {
    const { host, bin } = setup();
    host.pushSamples(tone(960), 0);
    host.begin("system-audio");
    host.end("host-stopped");
    host.pushSamples(tone(960), 0);
    expect(bin.length).toBe(0);
  });

  test("end sends stream.stop once with the reason, and a restart gets a new id and seq 0", () => {
    const { host, json, bin } = setup();
    host.begin("browser-tab");
    host.pushSamples(tone(960), 0);
    host.end("source-ended");
    host.end("source-ended");
    expect(json.filter((m) => m.type === "stream.stop")).toEqual([
      expect.objectContaining({ streamId: "s1", reason: "source-ended" }),
    ]);
    expect(host.streamId).toBeNull();
    host.begin("browser-tab");
    host.pushSamples(tone(960), 100);
    expect(decodeFramePacket(bin.at(-1)!).seq).toBe(0);
    expect(host.streamId).toBe("s2");
  });

  test("begin while live ends the previous stream first", () => {
    const { host, json } = setup();
    host.begin("system-audio");
    host.begin("browser-tab");
    expect(json.map((m) => m.type)).toEqual(["stream.start", "stream.stop", "stream.start"]);
    expect(json[1]!.reason).toBe("host-stopped");
  });

  test("setDelay clamps to 150–500 and broadcasts only real changes", () => {
    const { host, json } = setup();
    host.begin("system-audio");
    host.setDelay(9999);
    host.setDelay(500);
    host.setDelay(1);
    expect(host.playoutDelayMs).toBe(150);
    expect(json.filter((m) => m.type === "stream.config").map((m) => m.playoutDelayMs)).toEqual([500, 150]);
  });

  test("a node needing more delay raises the host delay (clamped); smaller recommendations never lower it", () => {
    const { host, json } = setup();
    host.begin("system-audio");
    expect(host.onNodeStats(180)).toBe(false);
    expect(host.onNodeStats(320)).toBe(true);
    expect(host.playoutDelayMs).toBe(320);
    expect(host.onNodeStats(900)).toBe(true);
    expect(host.playoutDelayMs).toBe(500);
    expect(host.onNodeStats(NaN)).toBe(false);
    expect(json.filter((m) => m.type === "stream.config").length).toBe(2);
  });

  test("stats with no live stream are ignored", () => {
    const { host, json } = setup();
    expect(host.onNodeStats(400)).toBe(false);
    expect(json.length).toBe(0);
  });
});

describe("LiveStreamHost with an external (native) frame source", () => {
  test("begin can announce opus, and relayFrame forwards bytes untouched while live", () => {
    const { host, json, bin } = setup();
    host.begin("system-audio", 250, "opus");
    expect(json[0]).toMatchObject({ type: "stream.start", codec: "opus", sourceKind: "system-audio" });
    host.relayFrame(new Uint8Array([9, 9, 9]));
    expect(bin).toEqual([new Uint8Array([9, 9, 9])]);
    host.end("host-stopped");
    host.relayFrame(new Uint8Array([1]));
    expect(bin.length).toBe(1);
  });

  test("a stats recommendation for an earlier stream is ignored by the current one", () => {
    const { host, json } = setup();
    host.begin("browser-tab");
    host.end("host-stopped");
    host.begin("browser-tab"); // s2
    json.length = 0;
    expect(host.onNodeStats(400, "s1")).toBe(false);
    expect(host.playoutDelayMs).toBe(250);
    expect(json).toEqual([]);
    expect(host.onNodeStats(400, "s2")).toBe(true);
    expect(host.playoutDelayMs).toBe(400);
  });

  test("a delay change that fails to send is not committed, so the retry is sent", () => {
    const json: Record<string, unknown>[] = [];
    let down = true;
    const t: HostTransport = {
      sendJson: (m) => {
        if (down && m.type === "stream.config") throw new Error("socket closed");
        json.push(m);
      },
      sendBinary: () => {},
    };
    const host = new LiveStreamHost({ transport: t, encoder: { encode: encodePcm16Payload }, newId: () => "s1" });
    host.begin("browser-tab");
    expect(() => host.setDelay(350)).toThrow("socket closed");
    expect(host.playoutDelayMs).toBe(250);
    down = false;
    host.setDelay(350);
    expect(host.playoutDelayMs).toBe(350);
    expect(json.filter((m) => m.type === "stream.config")).toEqual([
      expect.objectContaining({ streamId: "s1", playoutDelayMs: 350 }),
    ]);
  });
});

describe("LiveStreamHost.pushPcm16 (native capture frames)", () => {
  test("20 ms PCM16 stereo capture frames become decodable packets stamped by host time", () => {
    const { host, bin } = setup();
    host.begin("system-audio");
    const frame = new Uint8Array(960 * 2 * 2);
    new DataView(frame.buffer).setInt16(0, 16384, true);
    host.pushPcm16(frame, 7000);
    host.pushPcm16(frame, 7020);
    expect(bin.length).toBe(2);
    const p = decodeFramePacket(bin[0]!);
    expect(p.captureHostMs).toBeCloseTo(7000, 3);
    expect(new DataView(p.payload.buffer, p.payload.byteOffset).getInt16(0, true)).toBe(16384);
  });

  test("a frame before begin is dropped", () => {
    const { host, bin } = setup();
    host.pushPcm16(new Uint8Array(3840), 0);
    expect(bin.length).toBe(0);
  });

  test("an odd-length buffer is ignored rather than throwing", () => {
    const { host } = setup();
    host.begin("system-audio");
    expect(() => host.pushPcm16(new Uint8Array(3), 0)).not.toThrow();
  });
});
