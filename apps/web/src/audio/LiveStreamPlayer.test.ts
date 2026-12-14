import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { LiveStreamPlayer } from "./LiveStreamPlayer";
import type { AudioEngine } from "./AudioEngine";

type Msg = { t: string };
class FakeNode {
  static created: FakeNode[] = [];
  connected = true;
  posted: Msg[] = [];
  port = { postMessage: (m: Msg) => this.posted.push(m), onmessage: null as unknown };
  constructor() {
    FakeNode.created.push(this);
  }
  connect() {}
  disconnect() {
    this.connected = false;
  }
}

function setup() {
  let release!: () => void;
  let enter!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  /** Resolves once the player is inside addModule(): the point cancellation must still win. */
  const entered = new Promise<void>((r) => (enter = r));
  const engine = {
    unlock: async () => {},
    gain: {},
    ctx: {
      audioWorklet: {
        addModule: () => {
          enter();
          return gate;
        },
      },
      currentTime: 0,
      baseLatency: 0,
    },
  } as unknown as AudioEngine;
  return { player: new LiveStreamPlayer(engine), release, entered };
}

const g = globalThis as Record<string, unknown>;
let savedNode: unknown;
beforeEach(() => {
  FakeNode.created = [];
  savedNode = g.AudioWorkletNode;
  g.AudioWorkletNode = FakeNode;
});
afterEach(() => {
  g.AudioWorkletNode = savedNode;
});

describe("LiveStreamPlayer start/stop races", () => {
  test("stop() while the worklet module loads leaves no node and no clock timer", async () => {
    const { player, release, entered } = setup();
    const started = player.start(250);
    await entered;
    player.stop();
    release();
    await started;
    expect(FakeNode.created.filter((n) => n.connected)).toHaveLength(0);
    player.pushFrame(new ArrayBuffer(8)); // must not throw or post to a dead node
  });

  test("dispose() while loading leaves no connected node", async () => {
    const { player, release, entered } = setup();
    const started = player.start(250);
    await entered;
    player.dispose();
    release();
    await started;
    expect(FakeNode.created.filter((n) => n.connected)).toHaveLength(0);
  });

  test("overlapping starts create exactly one connected node", async () => {
    const { player, release } = setup();
    const a = player.start(250);
    const b = player.start(300);
    await Promise.resolve();
    release();
    await Promise.all([a, b]);
    expect(FakeNode.created.filter((n) => n.connected)).toHaveLength(1);
    player.dispose();
  });

  test("a start queued behind a slow one is cancelled by dispose() too", async () => {
    const { player, release, entered } = setup();
    const a = player.start(250);
    await entered;
    const b = player.start(300); // queues behind a
    player.dispose();
    release();
    await Promise.all([a, b]);
    expect(FakeNode.created.filter((n) => n.connected)).toHaveLength(0);
  });

  test("a start requested after stop() still works", async () => {
    const { player, release, entered } = setup();
    const a = player.start(250);
    await entered;
    player.stop();
    const b = player.start(250);
    release();
    await Promise.all([a, b]);
    expect(FakeNode.created.filter((n) => n.connected)).toHaveLength(1);
    player.stop();
  });

  test("a delay change while unlock() is pending wins over the delay start() was called with", async () => {
    let unlock!: () => void;
    const gate = new Promise<void>((r) => (unlock = r));
    const engine = {
      unlock: () => gate,
      gain: {},
      ctx: { audioWorklet: { addModule: async () => {} }, currentTime: 0, baseLatency: 0 },
    } as unknown as AudioEngine;
    const player = new LiveStreamPlayer(engine);
    const started = player.start(250);
    await Promise.resolve();
    player.setDelay(400);
    unlock();
    await started;
    const delays = FakeNode.created.flatMap((n) => n.posted).filter((m) => m.t === "delay") as unknown as { ms: number }[];
    expect(delays.at(-1)?.ms).toBe(400);
  });
});
