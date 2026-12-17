import { describe, expect, test } from "bun:test";
import { evaluatePhase3, PHASE3_TARGETS } from "./phase3";

const good = {
  skewWifiMs: 12,
  skewBluetoothMs: 20,
  nativeLocalizationErrorM: 0.3,
  webLocalizationErrorM: 0.4,
  lockedScreenMin: 30,
  underruns: 0,
  timeToJoinMs: 9000,
};

describe("phase 3 metrics", () => {
  test("targets match the PRD and the ticket", () => {
    expect(PHASE3_TARGETS).toMatchObject({ skewWifiMs: 15, skewBluetoothMs: 25, positionErrorM: 0.5, lockedScreenMin: 30, joinSec: 15 });
  });

  test("a good run passes every check", () => {
    const ev = evaluatePhase3(good);
    expect(ev.every((e) => e.pass === true)).toBe(true);
  });

  test("unmeasured values are null, never a silent pass", () => {
    const ev = evaluatePhase3({});
    expect(ev.every((e) => e.pass === null)).toBe(true);
  });

  test("Wi-Fi skew over 15 ms fails; Bluetooth is allowed up to 25 ms", () => {
    const by = (m: Parameters<typeof evaluatePhase3>[0]) => Object.fromEntries(evaluatePhase3(m).map((e) => [e.metric, e.pass]));
    expect(by({ ...good, skewWifiMs: 16 }).skewWifiMs).toBe(false);
    expect(by({ ...good, skewBluetoothMs: 25 }).skewBluetoothMs).toBe(true);
    expect(by({ ...good, skewBluetoothMs: 26 }).skewBluetoothMs).toBe(false);
  });

  test("native localization must be within 0.5 m and no worse than web-only in the same room", () => {
    const by = (m: Parameters<typeof evaluatePhase3>[0]) => Object.fromEntries(evaluatePhase3(m).map((e) => [e.metric, e.pass]));
    expect(by({ ...good, nativeLocalizationErrorM: 0.45, webLocalizationErrorM: 0.4 }).nativeVsWeb).toBe(false);
    expect(by({ ...good, nativeLocalizationErrorM: 0.6, webLocalizationErrorM: 0.7 }).nativeLocalizationM).toBe(false);
    expect(by({ ...good, nativeLocalizationErrorM: 0.4, webLocalizationErrorM: 0.4 }).nativeVsWeb).toBe(true);
  });

  test("a locked-screen run needs 30 minutes and zero underruns", () => {
    const by = (m: Parameters<typeof evaluatePhase3>[0]) => Object.fromEntries(evaluatePhase3(m).map((e) => [e.metric, e.pass]));
    expect(by({ ...good, lockedScreenMin: 29 }).lockedScreenMin).toBe(false);
    expect(by({ ...good, underruns: 1 }).underruns).toBe(false);
  });
});
