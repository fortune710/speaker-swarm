/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import type { PlayerBackend, PlayerStatus } from "./PlayerBackend";

/**
 * Behaviour every audio engine must provide. Run it against each backend
 * (FakeBackend in CI, the expo-audio mapping with a mocked module, native
 * engines on device). `settle` lets async engines flush status events.
 */
export function runPlayerBackendContract(
  name: string,
  makeBackend: () => PlayerBackend,
  settle: () => Promise<void> = async () => {},
): void {
  describe(`PlayerBackend contract: ${name}`, () => {
    const URL = "https://example.com/a.wav";

    test("load reports a loaded status", async () => {
      const backend = makeBackend();
      const seen: PlayerStatus[] = [];
      backend.onStatus((s) => seen.push(s));
      await backend.load(URL, { downloadFirst: true });
      await settle();
      expect(seen.at(-1)?.isLoaded).toBe(true);
      backend.dispose();
    });

    test("play then pause toggles playing", async () => {
      const backend = makeBackend();
      const seen: PlayerStatus[] = [];
      backend.onStatus((s) => seen.push(s));
      await backend.load(URL);
      backend.play();
      await settle();
      expect(seen.at(-1)?.playing).toBe(true);
      backend.pause();
      await settle();
      expect(seen.at(-1)?.playing).toBe(false);
      backend.dispose();
    });

    test("seekToMs moves the position within tolerance", async () => {
      const backend = makeBackend();
      await backend.load(URL);
      await backend.seekToMs(1500);
      await settle();
      expect(Math.abs(backend.getPositionMs() - 1500)).toBeLessThanOrEqual(50);
      backend.dispose();
    });

    test("setRate is readable back", async () => {
      const backend = makeBackend();
      await backend.load(URL);
      backend.setRate(1.001);
      expect(backend.getRate()).toBeCloseTo(1.001, 6);
      backend.dispose();
    });

    test("unsubscribe stops status delivery", async () => {
      const backend = makeBackend();
      let count = 0;
      const off = backend.onStatus(() => count++);
      await backend.load(URL);
      await settle();
      off();
      const before = count;
      backend.play();
      await settle();
      expect(count).toBe(before);
      backend.dispose();
    });

    test("dispose is safe to call twice", async () => {
      const backend = makeBackend();
      await backend.load(URL);
      backend.dispose();
      expect(() => backend.dispose()).not.toThrow();
    });
  });
}
