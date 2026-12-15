/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { createBatteryPrompt } from "./batteryOptimization";

function setup(opts: { platform?: string; ignoring?: boolean; stored?: string; failFirst?: boolean; failAll?: boolean } = {}) {
  const store = new Map<string, string>();
  if (opts.stored) store.set("battery-prompt", opts.stored);
  const launched: Array<{ action: string; data?: string }> = [];
  const prompt = createBatteryPrompt({
    platform: opts.platform ?? "android",
    packageName: "app.speaker.swarm",
    manufacturer: "samsung",
    storage: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
    },
    isIgnoringOptimizations: () => opts.ignoring ?? false,
    startActivity: async (action, params) => {
      launched.push({ action, data: params?.data });
      if (opts.failAll || (opts.failFirst && launched.length === 1)) throw new Error("no activity");
    },
  });
  return { prompt, store, launched };
}

describe("battery optimization prompt", () => {
  test("is shown on a fresh install", async () => {
    expect(await setup().prompt.shouldShow()).toBe(true);
  });

  test("never on iOS", async () => {
    expect(await setup({ platform: "ios" }).prompt.shouldShow()).toBe(false);
  });

  test("not when the app is already exempt from battery optimization", async () => {
    expect(await setup({ ignoring: true }).prompt.shouldShow()).toBe(false);
  });

  test("'Don't ask again' is permanent, across restarts", async () => {
    const first = setup();
    await first.prompt.dontAskAgain();
    expect(await first.prompt.shouldShow()).toBe(false);
    const restarted = setup({ stored: first.store.get("battery-prompt") });
    expect(await restarted.prompt.shouldShow()).toBe(false);
  });

  test("'Not now' hides it for this session only", async () => {
    const t = setup();
    t.prompt.snooze();
    expect(await t.prompt.shouldShow()).toBe(false);
    expect(t.store.size).toBe(0);
    const next = setup(); // a later session
    expect(await next.prompt.shouldShow()).toBe(true);
  });

  test("opening settings goes to the battery optimization screen and stops asking", async () => {
    const t = setup();
    expect(await t.prompt.openSettings()).toBe("battery");
    expect(t.launched[0]?.action).toBe("android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS");
    expect(await t.prompt.shouldShow()).toBe(false);
  });

  test("falls back to the app's details page when the battery screen is missing", async () => {
    const t = setup({ failFirst: true });
    expect(await t.prompt.openSettings()).toBe("app-details");
    expect(t.launched[1]).toEqual({
      action: "android.settings.APPLICATION_DETAILS_SETTINGS",
      data: "package:app.speaker.swarm",
    });
  });

  test("reports failure (and keeps asking) when no settings screen can be opened", async () => {
    const t = setup({ failAll: true });
    expect(await t.prompt.openSettings()).toBe("failed");
    expect(await t.prompt.shouldShow()).toBe(true);
  });

  test("offers vendor-specific guidance", () => {
    expect(setup().prompt.hint.vendor).toBe("Samsung");
  });
});
