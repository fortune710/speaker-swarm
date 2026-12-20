import { describe, expect, test } from "bun:test";

import type { HostState } from "./HostSession";
import { calibrationPill, formatClock, speakersPill, syncPill, transportSummary } from "./hostSummary";

const idle: HostState = { source: null, live: false, playing: false, playoutDelayMs: 250, level: 0 };

describe("speakersPill", () => {
  test("pluralises", () => {
    expect(speakersPill(0)).toBe("0 speakers live");
    expect(speakersPill(1)).toBe("1 speaker live");
    expect(speakersPill(4)).toBe("4 speakers live");
  });
});

describe("syncPill", () => {
  test("shows 0 ms before there is a measurement", () => {
    expect(syncPill(null)).toBe("Sync 0 ms");
  });

  test("shows the magnitude with one decimal, like the web header", () => {
    expect(syncPill(-3.46)).toBe("Sync ±3.5 ms");
    expect(syncPill(0)).toBe("Sync ±0.0 ms");
  });
});

describe("calibrationPill", () => {
  test("reports what calibration is doing", () => {
    expect(calibrationPill({ active: false, micOn: false, sessionId: null })).toEqual({ label: "Not calibrated", tone: "neutral" });
    expect(calibrationPill({ active: true, micOn: false, sessionId: "s" })).toEqual({ label: "Calibrating…", tone: "warn" });
  });
});

describe("transportSummary", () => {
  test("says nothing is playing when there is no source", () => {
    expect(transportSummary(idle, null)).toEqual({ title: "Nothing playing", subtitle: "Pick a source", playing: false, canPlayPause: false, canPrev: false, canNext: false });
  });

  test("shows a file by name and lets the host pause it", () => {
    expect(transportSummary({ ...idle, source: "file", playing: true, fileName: "song.mp3" }, null)).toEqual({
      title: "song.mp3",
      subtitle: "Local file",
      playing: true,
      canPlayPause: true,
      canPrev: true,
      canNext: false,
    });
  });

  test("shows the phone's track while sharing system audio, and a generic title without it", () => {
    const live = { ...idle, source: "system-audio" as const, live: true };
    expect(transportSummary(live, { title: "Song", artist: "Band", album: "", artwork: null, playing: true, sourceApp: "Music" })).toMatchObject({
      title: "Song",
      subtitle: "Band · Music",
      playing: true,
      canPlayPause: true,
      canPrev: true,
      canNext: true,
    });
    expect(transportSummary(live, null)).toMatchObject({
      title: "Phone audio",
      subtitle: "Sharing this device's audio",
      playing: true,
      canPlayPause: false,
      canPrev: false,
      canNext: false,
    });
  });
});

describe("formatClock", () => {
  test("m:ss, like the web progress bar", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(5_400)).toBe("0:05");
    expect(formatClock(65_000)).toBe("1:05");
    expect(formatClock(3_725_000)).toBe("62:05");
  });

  test("never negative or NaN", () => {
    expect(formatClock(-10)).toBe("0:00");
    expect(formatClock(Number.NaN)).toBe("0:00");
  });
});
