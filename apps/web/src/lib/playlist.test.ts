import { describe, expect, test } from "bun:test";
import {
  DEFAULT_REPEAT,
  PREV_RESTART_MS,
  advanceTo,
  backTo,
  canGoNext,
  canShuffle,
  resolvePrev,
  transportAvailability,
  nextRepeat,
  pickAfterEnd,
  pickNext,
  pickPrev,
  type PlaylistState,
} from "./playlist";

const base = (over: Partial<PlaylistState> = {}): PlaylistState => ({
  ids: ["a", "b", "c"],
  currentId: "a",
  history: [],
  shuffle: false,
  repeat: "off",
  ...over,
});

describe("playlist", () => {
  test("next walks forward and stops at the end when repeat is off", () => {
    expect(pickNext(base())).toBe("b");
    expect(pickNext(base({ currentId: "c" }))).toBeNull();
    expect(canGoNext(base({ currentId: "c" }))).toBe(false);
  });

  test("repeat all wraps", () => {
    expect(pickNext(base({ currentId: "c", repeat: "all" }))).toBe("a");
  });

  test("repeat one replays on end but Next still advances", () => {
    const s = base({ currentId: "b", repeat: "one" });
    expect(pickAfterEnd(s)).toBe("b");
    expect(pickNext(s)).toBe("c");
  });

  test("shuffle never picks the current track", () => {
    const s = base({ shuffle: true });
    for (const r of [0, 0.3, 0.6, 0.99]) {
      expect(pickNext(s, () => r)).not.toBe("a");
    }
  });

  test("single track: shuffle with repeat off ends, repeat all replays", () => {
    expect(pickNext(base({ ids: ["a"], shuffle: true }))).toBeNull();
    expect(pickNext(base({ ids: ["a"], shuffle: true, repeat: "all" }))).toBe("a");
  });

  test("previous follows history, then list order, then wraps with repeat all", () => {
    let s = base();
    s = advanceTo(s, "c");
    expect(pickPrev(s)).toBe("a");
    s = backTo(s, "a");
    expect(s.currentId).toBe("a");
    expect(s.history).toEqual([]);
    expect(pickPrev(s)).toBeNull();
    expect(pickPrev(base({ repeat: "all" }))).toBe("c");
    expect(pickPrev(base({ currentId: "b" }))).toBe("a");
  });

  test("repeat cycles off, all, one", () => {
    expect(nextRepeat("off")).toBe("all");
    expect(nextRepeat("all")).toBe("one");
    expect(nextRepeat("one")).toBe("off");
  });
});

const lone = (over: Partial<PlaylistState> = {}): PlaylistState =>
  base({ ids: ["only"], currentId: "only", ...over });

describe("a lone track with repeat off (valid track, nothing next)", () => {
  test("Next and Shuffle are both unavailable", () => {
    const s = lone({ repeat: "off" });
    expect(canGoNext(s)).toBe(false);
    expect(canShuffle(s)).toBe(false);
    const a = transportAvailability(s, true);
    expect(a.next).toBe(false);
    expect(a.shuffle).toBe(false);
  });

  test("they stay unavailable even if shuffle was already on", () => {
    const s = lone({ repeat: "off", shuffle: true });
    expect(pickNext(s)).toBeNull();
    expect(canGoNext(s)).toBe(false);
    expect(transportAvailability(s, true).shuffle).toBe(false);
  });

  test("Previous and Repeat remain usable", () => {
    const a = transportAvailability(lone({ repeat: "off" }), true);
    expect(a.prev).toBe(true);
    expect(a.repeat).toBe(true);
  });

  test("the track ends and nothing follows", () => {
    expect(pickAfterEnd(lone({ repeat: "off" }))).toBeNull();
    expect(pickAfterEnd(lone({ repeat: "off", shuffle: true }))).toBeNull();
  });

  test("Previous just restarts it", () => {
    expect(resolvePrev(lone({ repeat: "off" }), 0)).toEqual({ kind: "restart" });
    expect(resolvePrev(lone({ repeat: "off" }), 1500)).toEqual({ kind: "restart" });
  });
});

describe("a lone track with repeat turned on", () => {
  test("repeat is off by default", () => {
    expect(DEFAULT_REPEAT).toBe("off");
  });

  test("it plays again when it ends", () => {
    expect(pickAfterEnd(lone({ repeat: "all" }))).toBe("only");
    expect(pickAfterEnd(lone({ repeat: "one" }))).toBe("only");
  });

  test("Previous plays the same song again, from the start", () => {
    for (const repeat of ["all", "one"] as const) {
      expect(resolvePrev(lone({ repeat }), 0)).toEqual({ kind: "track", id: "only" });
    }
  });

  test("Previous after the restart threshold restarts instead", () => {
    expect(resolvePrev(lone({ repeat: "all" }), PREV_RESTART_MS + 1)).toEqual({ kind: "restart" });
    expect(resolvePrev(lone({ repeat: "all" }), PREV_RESTART_MS)).toEqual({ kind: "track", id: "only" });
  });

  test("Next replays it, so Next is available; Shuffle still has nothing to shuffle", () => {
    const a = transportAvailability(lone({ repeat: "all" }), true);
    expect(a.next).toBe(true);
    expect(a.shuffle).toBe(false);
    expect(pickNext(lone({ repeat: "all", shuffle: true }))).toBe("only");
  });
});

describe("edge cases", () => {
  test("empty queue or no current track: nothing to do", () => {
    const empty = base({ ids: [], currentId: null });
    expect(pickNext(empty)).toBeNull();
    expect(pickAfterEnd(empty)).toBeNull();
    expect(pickPrev(empty)).toBeNull();
    const a = transportAvailability(empty, true);
    expect(a).toEqual({ shuffle: false, prev: false, next: false, repeat: true });
  });

  test("a non-host can use nothing but the local-only mute and heart", () => {
    const a = transportAvailability(base({ repeat: "all" }), false);
    expect(a).toEqual({ shuffle: false, prev: false, next: false, repeat: false });
  });

  test("last track, repeat off: Next is off but Shuffle is on (other tracks exist)", () => {
    const s = base({ currentId: "c", repeat: "off" });
    const a = transportAvailability(s, true);
    expect(a.next).toBe(false);
    expect(a.shuffle).toBe(true);
  });

  test("first track with no history: Previous restarts (repeat off) or wraps (repeat all)", () => {
    expect(resolvePrev(base({ repeat: "off" }), 0)).toEqual({ kind: "restart" });
    expect(resolvePrev(base({ repeat: "all" }), 0)).toEqual({ kind: "track", id: "c" });
  });

  test("history ids that left the queue are ignored", () => {
    const s = base({ currentId: "b", history: ["gone"] });
    expect(pickPrev(s)).toBe("a");
  });

  test("advancing to the same track does not grow history; history is capped", () => {
    const same = advanceTo(base(), "a");
    expect(same.history).toEqual([]);
    let s = base();
    for (let i = 0; i < 80; i++) s = advanceTo(s, i % 2 === 0 ? "b" : "a");
    expect(s.history.length).toBe(50);
  });

  test("shuffle with a seeded random only ever lands on other tracks", () => {
    const s = base({ shuffle: true, currentId: "b" });
    const seen = new Set<string | null>();
    for (let r = 0; r < 1; r += 0.1) seen.add(pickNext(s, () => r));
    expect(seen.has("b")).toBe(false);
    expect(seen).toEqual(new Set(["a", "c"]));
  });

  test("Previous goes back to the last track played even under shuffle", () => {
    let s = base({ shuffle: true });
    s = advanceTo(s, "c");
    expect(resolvePrev(s, 100)).toEqual({ kind: "track", id: "a" });
  });
});
