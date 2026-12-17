/// <reference types="bun" />
import { beforeEach, describe, expect, test } from "bun:test";
import { defaultChirpSpec, renderChirp } from "@swarm/core";

import { FakeTimers } from "../playback/FakeTimers";
import { createFakeMic, type FakeMic } from "../testing/fakeMic";
import { MobileCalibrationSession } from "./MobileCalibrationSession";

const SR = 48_000;
const spec = defaultChirpSpec();

interface Sent {
  type: string;
  [k: string]: unknown;
}

function setup(nodeId: string | null = "me") {
  const timers = new FakeTimers();
  const mic = createFakeMic(SR);
  const sent: Sent[] = [];
  const chirps: { at: number }[] = [];
  const states: { active: boolean; micOn: boolean }[] = [];
  const session = new MobileCalibrationSession({
    client: { send: (m) => void sent.push(m as Sent) },
    getNodeId: () => nodeId ?? undefined,
    mic,
    timers,
    nowHostMs: () => timers.now,
    emitChirp: async () => void chirps.push({ at: timers.now }),
    sampleRate: SR,
  });
  session.subscribe((s) => states.push({ active: s.active, micOn: s.micOn }));
  return { timers, mic, sent, chirps, states, session };
}

/** Audio the mic would hear: quiet noise plus our chirp arriving `delayMs` after `slotHostMs`. */
function heard(mic: FakeMic, fromHostMs: number, lengthMs: number, slotHostMs: number, delayMs: number) {
  const n = Math.round((lengthMs / 1000) * SR);
  const buf = new Float32Array(n);
  let s = 7;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    buf[i] = ((s / 0xffffffff) * 2 - 1) * 0.005;
  }
  const chirp = renderChirp(spec, SR);
  const at = Math.round(((slotHostMs + delayMs - fromHostMs) / 1000) * SR);
  for (let i = 0; i < chirp.length && at + i < n; i++) buf[at + i]! += chirp[i]! * 0.5;
  for (let i = 0; i < n; i += 4800) mic.emit(buf.subarray(i, i + 4800), fromHostMs + (i / SR) * 1000);
}

describe("MobileCalibrationSession", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  test("prepare starts the mic and answers calib.ready ok with the honoured flag", async () => {
    await t.session.onPrepare("s1");
    expect(t.mic.running).toBe(true);
    expect(t.sent).toEqual([
      { type: "calib.ready", sessionId: "s1", mic: "ok", constraintsHonored: true },
    ]);
  });

  test("constraintsHonored false is reported honestly when the OS keeps processing on", async () => {
    t.mic.setConstraintsHonored(false);
    await t.session.onPrepare("s1");
    expect(t.sent[0]).toMatchObject({ mic: "ok", constraintsHonored: false });
  });

  test("a denied permission answers mic denied and leaves the mic off", async () => {
    t.mic.failNextStart({ code: "denied" });
    await t.session.onPrepare("s1");
    expect(t.sent).toEqual([
      { type: "calib.ready", sessionId: "s1", mic: "denied", constraintsHonored: false },
    ]);
    expect(t.mic.running).toBe(false);
    expect(t.states.at(-1)).toEqual({ active: false, micOn: false });
  });

  test("any other mic failure answers mic error", async () => {
    t.mic.failNextStart(new Error("audio source busy"));
    await t.session.onPrepare("s1");
    expect(t.sent[0]).toMatchObject({ mic: "error" });
  });

  test("emits our chirp at our slot time, not at other nodes' slots", async () => {
    await t.session.onPrepare("s1");
    const start = t.timers.now;
    await t.session.onStart({
      sessionId: "s1",
      chirpSpec: spec,
      reps: 1,
      schedule: [
        { nodeId: "other", hostTimeMs: start + 500, rep: 0 },
        { nodeId: "me", hostTimeMs: start + 950, rep: 0 },
      ],
    });
    t.timers.advance(1200);
    expect(t.chirps).toEqual([{ at: start + 950 }]);
  });

  test("measures other nodes' chirps and reports scalars only, then stops the mic", async () => {
    await t.session.onPrepare("s1");
    const start = t.timers.now;
    await t.session.onStart({
      sessionId: "s1",
      chirpSpec: spec,
      reps: 1,
      schedule: [{ nodeId: "other", hostTimeMs: start + 500, rep: 0 }],
    });
    heard(t.mic, start, 1500, start + 500, 9);
    t.timers.advance(2000);

    const report = t.sent.find((m) => m.type === "calib.report") as Sent & {
      measurements: { emitterNodeId: string; tdoaMs: number; confidence: number }[];
    };
    expect(report.sessionId).toBe("s1");
    expect(report.measurements).toHaveLength(1);
    expect(report.measurements[0]!.emitterNodeId).toBe("other");
    expect(Math.abs(report.measurements[0]!.tdoaMs - 9)).toBeLessThan(0.5);
    // Privacy: nothing but numbers and ids leaves the device.
    expect(JSON.stringify(t.sent)).not.toMatch(/Float32Array|samples|pcm/i);
    for (const m of t.sent) for (const v of Object.values(m)) expect(ArrayBuffer.isView(v)).toBe(false);
  });

  test("mic is off within 500 ms of the report", async () => {
    await t.session.onPrepare("s1");
    const start = t.timers.now;
    await t.session.onStart({
      sessionId: "s1",
      chirpSpec: spec,
      reps: 1,
      schedule: [{ nodeId: "other", hostTimeMs: start + 500, rep: 0 }],
    });
    t.timers.advance(1500); // slot end (950) + 600 guard => report due
    expect(t.sent.some((m) => m.type === "calib.report")).toBe(true);
    t.timers.advance(500);
    expect(t.mic.running).toBe(false);
  });

  test("cancel mid-session stops the mic, drops pending chirps and sends no report", async () => {
    await t.session.onPrepare("s1");
    const start = t.timers.now;
    await t.session.onStart({
      sessionId: "s1",
      chirpSpec: spec,
      reps: 1,
      schedule: [{ nodeId: "me", hostTimeMs: start + 1000, rep: 0 }],
    });
    t.session.onCancel("s1");
    t.timers.advance(5000);
    expect(t.mic.running).toBe(false);
    expect(t.chirps).toEqual([]);
    expect(t.sent.some((m) => m.type === "calib.report")).toBe(false);
    expect(t.timers.pendingCount()).toBe(0);
  });

  test("a cancel for an older session does not end the current one", async () => {
    await t.session.onPrepare("s2");
    t.session.onCancel("s1");
    expect(t.mic.running).toBe(true);
  });

  test("backgrounding the app ends calibration and releases the mic", async () => {
    await t.session.onPrepare("s1");
    t.session.onBackground();
    expect(t.mic.running).toBe(false);
    expect(t.states.at(-1)).toEqual({ active: false, micOn: false });
  });

  test("calib.done also releases the mic", async () => {
    await t.session.onPrepare("s1");
    t.session.onDone("s1");
    expect(t.mic.running).toBe(false);
  });

  test("the mic indicator is on only while the mic is capturing", async () => {
    await t.session.onPrepare("s1");
    expect(t.states.some((s) => s.micOn)).toBe(true);
    t.session.onCancel("s1");
    expect(t.states.at(-1)?.micOn).toBe(false);
  });

  test("a prepare that is cancelled while the permission prompt is open says nothing", async () => {
    const p = t.session.onPrepare("s1");
    t.session.onCancel("s1");
    await p;
    expect(t.sent).toEqual([]);
    expect(t.mic.running).toBe(false);
  });

  test("no node id yet: onStart does nothing", async () => {
    const x = setup(null);
    await x.session.onPrepare("s1");
    await x.session.onStart({ sessionId: "s1", chirpSpec: spec, reps: 1, schedule: [] });
    expect(x.timers.pendingCount()).toBe(0);
  });
});
