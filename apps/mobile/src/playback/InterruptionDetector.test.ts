/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { FakeBackend } from "./FakeBackend";
import { FakeTimers } from "./FakeTimers";
import { InterruptionDetector } from "./InterruptionDetector";
import { PlayerPort } from "./PlayerPort";

async function setup() {
  const backend = new FakeBackend();
  const port = new PlayerPort(backend);
  const timers = new FakeTimers();
  const events: string[] = [];
  const detector = new InterruptionDetector({
    player: port,
    timers,
    debounceMs: 100,
    onInterrupted: () => events.push("interrupted"),
    onResumed: () => events.push("resumed"),
    onReset: () => events.push("reset"),
  });
  await port.load("u");
  port.play(); // our own play: must not look like anything
  return { backend, port, timers, events, detector };
}

describe("InterruptionDetector", () => {
  test("the app's own play and pause are never interruptions", async () => {
    const t = await setup();
    t.port.pause();
    t.port.play();
    t.timers.advance(500);
    expect(t.events).toEqual([]);
  });

  test("a system pause while we want to play is an interruption", async () => {
    const t = await setup();
    t.backend.emit({ playing: false });
    expect(t.events).toEqual(["interrupted"]);
    expect(t.detector.isInterrupted).toBe(true);
  });

  test("a system resume is reported after the debounce, not before", async () => {
    const t = await setup();
    t.backend.emit({ playing: false });
    t.backend.emit({ playing: true });
    t.timers.advance(99);
    expect(t.events).toEqual(["interrupted"]);
    t.timers.advance(1);
    expect(t.events).toEqual(["interrupted", "resumed"]);
    expect(t.detector.isInterrupted).toBe(false);
  });

  test("a declined call (pause, resume, pause, resume in quick succession) gives one of each", async () => {
    const t = await setup();
    t.backend.emit({ playing: false });
    t.backend.emit({ playing: true });
    t.timers.advance(40);
    t.backend.emit({ playing: false });
    t.backend.emit({ playing: true });
    t.timers.advance(500);
    expect(t.events).toEqual(["interrupted", "resumed"]);
  });

  test("two separate interruptions each report", async () => {
    const t = await setup();
    t.backend.emit({ playing: false });
    t.backend.emit({ playing: true });
    t.timers.advance(200);
    t.backend.emit({ playing: false });
    t.backend.emit({ playing: true });
    t.timers.advance(200);
    expect(t.events).toEqual(["interrupted", "resumed", "interrupted", "resumed"]);
  });

  test("an interruption that never ends stays interrupted and never reports a resume", async () => {
    const t = await setup();
    t.backend.emit({ playing: false });
    t.timers.advance(60_000);
    expect(t.events).toEqual(["interrupted"]);
    expect(t.detector.isInterrupted).toBe(true);
  });

  test("buffering stalls are not interruptions", async () => {
    const t = await setup();
    t.backend.emit({ playing: false, isBuffering: true });
    expect(t.events).toEqual([]);
  });

  test("reaching the end of the track is not an interruption", async () => {
    const t = await setup();
    t.backend.emit({ playing: false, didJustFinish: true });
    expect(t.events).toEqual([]);
  });

  test("the audio service being reset is reported once for a resync", async () => {
    const t = await setup();
    t.backend.emit({ mediaServicesDidReset: true });
    t.backend.emit({ mediaServicesDidReset: true, positionMs: 5 });
    expect(t.events).toEqual(["reset"]);
  });

  test("the host pausing during an interruption clears it with no resume report", async () => {
    const t = await setup();
    t.backend.emit({ playing: false });
    t.backend.emit({ playing: true });
    t.port.pause(); // the session parks the player on the host's command
    t.timers.advance(500);
    expect(t.events).toEqual(["interrupted"]);
    expect(t.detector.isInterrupted).toBe(false);
  });

  test("dispose cancels a pending resume and stops listening", async () => {
    const t = await setup();
    t.backend.emit({ playing: false });
    t.backend.emit({ playing: true });
    t.detector.dispose();
    t.timers.advance(500);
    t.backend.emit({ playing: false });
    expect(t.events).toEqual(["interrupted"]);
  });
});
