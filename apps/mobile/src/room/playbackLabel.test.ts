/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { describePlayback } from "./playbackLabel";

describe("describePlayback", () => {
  test("idle: waiting for the host", () => {
    expect(describePlayback({ status: "idle", assetId: null, skewMs: null })).toBe(
      "Waiting for the host to start audio",
    );
  });

  test("loading", () => {
    expect(describePlayback({ status: "loading", assetId: "a", skewMs: null })).toBe(
      "Getting the audio ready…",
    );
  });

  test("ready", () => {
    expect(describePlayback({ status: "ready", assetId: "a", skewMs: null })).toBe(
      "Ready · waiting for the host to press play",
    );
  });

  test("playing shows the sync error in ms, signed", () => {
    expect(describePlayback({ status: "playing", assetId: "a", skewMs: 2.34 })).toBe(
      "Playing · in sync (+2.3 ms)",
    );
    expect(describePlayback({ status: "playing", assetId: "a", skewMs: -0.4 })).toBe(
      "Playing · in sync (-0.4 ms)",
    );
  });

  test("playing without a measurement yet", () => {
    expect(describePlayback({ status: "playing", assetId: "a", skewMs: null })).toBe(
      "Playing · syncing…",
    );
  });

  test("playing but far off is flagged as catching up", () => {
    expect(describePlayback({ status: "playing", assetId: "a", skewMs: 30 })).toBe(
      "Playing · catching up (+30.0 ms)",
    );
  });

  test("interrupted explains why", () => {
    expect(describePlayback({ status: "interrupted", assetId: "a", skewMs: null })).toBe(
      "Paused by the system (a call or another app) · will resume",
    );
  });

  test("error shows the reason", () => {
    expect(
      describePlayback({ status: "error", assetId: "a", skewMs: null, error: "404 Not Found" }),
    ).toBe("Audio problem: 404 Not Found");
    expect(describePlayback({ status: "error", assetId: "a", skewMs: null })).toBe(
      "Audio problem",
    );
  });
});
