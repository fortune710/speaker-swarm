import { METRIC_TARGETS } from "./targets";

/** Phase 3 (native mobile) exit targets: PRD §9 plus the ticket's native-vs-web and soak checks. */
export const PHASE3_TARGETS = {
  skewWifiMs: METRIC_TARGETS.skewMs,
  skewBluetoothMs: METRIC_TARGETS.skewBtMs,
  positionErrorM: METRIC_TARGETS.positionErrorM,
  lockedScreenMin: 30,
  joinSec: METRIC_TARGETS.joinSec,
} as const;

export interface Phase3Metrics {
  skewWifiMs?: number;
  skewBluetoothMs?: number;
  nativeLocalizationErrorM?: number;
  webLocalizationErrorM?: number;
  lockedScreenMin?: number;
  underruns?: number;
  timeToJoinMs?: number;
}

export interface Phase3Evaluation {
  metric:
    | "skewWifiMs"
    | "skewBluetoothMs"
    | "nativeLocalizationM"
    | "nativeVsWeb"
    | "lockedScreenMin"
    | "underruns"
    | "joinSec";
  value: number | undefined;
  target: number;
  /** null = not measured. A missing measurement is never a pass. */
  pass: boolean | null;
}

const cmp = (v: number | undefined, ok: (n: number) => boolean): boolean | null => (v === undefined ? null : ok(v));

export function evaluatePhase3(m: Phase3Metrics): Phase3Evaluation[] {
  const both = m.nativeLocalizationErrorM !== undefined && m.webLocalizationErrorM !== undefined;
  return [
    { metric: "skewWifiMs", value: m.skewWifiMs, target: PHASE3_TARGETS.skewWifiMs, pass: cmp(m.skewWifiMs, (n) => n <= PHASE3_TARGETS.skewWifiMs) },
    { metric: "skewBluetoothMs", value: m.skewBluetoothMs, target: PHASE3_TARGETS.skewBluetoothMs, pass: cmp(m.skewBluetoothMs, (n) => n <= PHASE3_TARGETS.skewBluetoothMs) },
    { metric: "nativeLocalizationM", value: m.nativeLocalizationErrorM, target: PHASE3_TARGETS.positionErrorM, pass: cmp(m.nativeLocalizationErrorM, (n) => n <= PHASE3_TARGETS.positionErrorM) },
    {
      metric: "nativeVsWeb",
      value: both ? m.nativeLocalizationErrorM! - m.webLocalizationErrorM! : undefined,
      target: 0,
      pass: both ? m.nativeLocalizationErrorM! <= m.webLocalizationErrorM! : null,
    },
    { metric: "lockedScreenMin", value: m.lockedScreenMin, target: PHASE3_TARGETS.lockedScreenMin, pass: cmp(m.lockedScreenMin, (n) => n >= PHASE3_TARGETS.lockedScreenMin) },
    { metric: "underruns", value: m.underruns, target: 0, pass: cmp(m.underruns, (n) => n === 0) },
    { metric: "joinSec", value: m.timeToJoinMs !== undefined ? m.timeToJoinMs / 1000 : undefined, target: PHASE3_TARGETS.joinSec, pass: cmp(m.timeToJoinMs, (n) => n / 1000 < PHASE3_TARGETS.joinSec) },
  ];
}
