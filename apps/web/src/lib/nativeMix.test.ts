import { describe, expect, test } from "bun:test";
import { NativeMixSync } from "./nativeMix";

type Call = [string, number, number | undefined, number | undefined];

function setup(owned: string[] = ["bt1", "bt2"]) {
  const calls: Call[] = [];
  let fail = false;
  let clock = 0;
  const sync = new NativeMixSync(
    async (id, gain, low, high) => {
      calls.push([id, gain, low, high]);
      if (fail) throw new Error("endpoint gone");
    },
    () => owned,
    () => clock,
  );
  return {
    sync,
    calls,
    owned,
    failNext: () => (fail = true),
    heal: () => (fail = false),
    advance: (ms: number) => (clock += ms),
    last: (id: string) => [...calls].reverse().find((c) => c[0] === id),
  };
}

const state = (nodeId: string, over: Partial<{ muted: boolean; solo: boolean; levelGain: number }> = {}) => ({
  nodeId,
  muted: false,
  solo: false,
  levelGain: 1,
  ...over,
});

describe("NativeMixSync", () => {
  test("muting a speaker the app owns silences that endpoint only", () => {
    const { sync, last } = setup();
    sync.onDeviceState([state("ep:bt1", { muted: true }), state("ep:bt2")]);
    expect(last("bt1")).toEqual(["bt1", 0, undefined, undefined]);
    expect(last("bt2")).toEqual(["bt2", 1, undefined, undefined]);
  });

  test("soloing another speaker silences these", () => {
    const { sync, last } = setup();
    sync.onDeviceState([state("ep:bt1"), state("ep:bt2"), state("phone", { solo: true })]);
    expect(last("bt1")![1]).toBe(0);
    expect(last("bt2")![1]).toBe(0);
  });

  test("a broadband spatial gain is applied on top of the gate", () => {
    const { sync, last } = setup();
    sync.onDeviceState([state("ep:bt1", { levelGain: 0.5 })]);
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.6 }]);
    expect(last("bt1")![1]).toBeCloseTo(0.3, 6);
    expect(last("bt1")![2]).toBeUndefined();
  });

  test("band gains are passed through and replace the broadband gain", () => {
    const { sync, last } = setup();
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.9, lowGain: 0.7, highGain: 0.4 }]);
    expect(last("bt1")).toEqual(["bt1", 1, 0.7, 0.4]);
    sync.onDeviceState([state("ep:bt1", { muted: true })]);
    expect(last("bt1")).toEqual(["bt1", 0, 0.7, 0.4]);
  });

  test("a frame without band gains clears the split again", () => {
    const { sync, last } = setup();
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.5, lowGain: 0, highGain: 1 }]);
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.5 }]);
    expect(last("bt1")).toEqual(["bt1", 0.5, undefined, undefined]);
  });

  test("identical or tiny changes are not sent again (frames arrive 30 times a second)", () => {
    const { sync, calls } = setup();
    const frame = [{ nodeId: "ep:bt1", gain: 0.5 }];
    sync.onSpatialFrame(frame);
    const n = calls.length;
    sync.onSpatialFrame(frame);
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.502 }]);
    expect(calls.length).toBe(n);
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.6 }]);
    expect(calls.length).toBe(n + 1);
  });

  test("speakers this window does not own are ignored", () => {
    const { sync, calls } = setup(["bt1"]);
    sync.onSpatialFrame([{ nodeId: "ep:other", gain: 0.1 }, { nodeId: "phone", gain: 0.2 }]);
    sync.onDeviceState([state("ep:other", { muted: true })]);
    expect(calls.filter((c) => c[0] !== "bt1").length).toBe(0);
  });

  test("a speaker that disappears mid-call does not break the stream of updates", async () => {
    const { sync, calls, failNext } = setup();
    failNext();
    expect(() => sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.2 }])).not.toThrow();
    await Promise.resolve();
    expect(calls.length).toBeGreaterThan(0);
  });

  test("reset forgets what was sent, so the next frame is sent in full", () => {
    const { sync, calls } = setup();
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.5 }]);
    const n = calls.length;
    sync.reset();
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.5 }]);
    expect(calls.length).toBeGreaterThan(n);
  });

  test("a failed update is retried later, not on every frame", async () => {
    const { sync, calls, failNext, heal, advance } = setup(["bt1"]);
    failNext();
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.2 }]);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.length).toBe(1);
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.4 }]);
    expect(calls.length).toBe(1); // backing off
    heal();
    advance(1500);
    sync.onSpatialFrame([{ nodeId: "ep:bt1", gain: 0.4 }]);
    expect(calls.length).toBe(2);
    expect(calls[1]).toEqual(["bt1", 0.4, undefined, undefined]);
  });

  test("refresh resends the current state (outputs just started)", () => {
    const { sync, calls } = setup(["bt1"]);
    sync.onDeviceState([state("ep:bt1", { muted: true })]);
    const n = calls.length;
    sync.refresh();
    expect(calls.length).toBe(n + 1);
    expect(calls[calls.length - 1]).toEqual(["bt1", 0, undefined, undefined]);
  });
});
