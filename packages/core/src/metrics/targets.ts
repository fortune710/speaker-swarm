/** PRD §9 success metric targets. */
export const METRIC_TARGETS = {
  joinSec: 15,
  positionErrorM: 0.5,
  skewMs: 15,
  skewBtMs: 25,
  throwLatencyMs: 80,
  surroundSoakMin: 30,
} as const;

export interface SessionMetrics {
  timeToJoinMs?: number;
  timeToAudioReadyMs?: number;
  calibrationDurationMs?: number;
  localizationErrorM?: number;
  interDeviceSkewMs?: number;
  throwLatencyMs?: number;
  surroundSessionMs?: number;
  surroundGlitchCount?: number;
  /** Must never contain raw mic PCM. */
  notes?: string[];
}

export interface MetricEvaluation {
  metric: keyof typeof METRIC_TARGETS | "surroundGlitches";
  value: number | undefined;
  target: number;
  pass: boolean | null;
}

export function evaluateMetrics(m: SessionMetrics): MetricEvaluation[] {
  return [
    {
      metric: "joinSec",
      value: m.timeToJoinMs !== undefined ? m.timeToJoinMs / 1000 : undefined,
      target: METRIC_TARGETS.joinSec,
      pass:
        m.timeToJoinMs === undefined ? null : m.timeToJoinMs / 1000 < METRIC_TARGETS.joinSec,
    },
    {
      metric: "positionErrorM",
      value: m.localizationErrorM,
      target: METRIC_TARGETS.positionErrorM,
      pass:
        m.localizationErrorM === undefined
          ? null
          : m.localizationErrorM <= METRIC_TARGETS.positionErrorM,
    },
    {
      metric: "skewMs",
      value: m.interDeviceSkewMs,
      target: METRIC_TARGETS.skewMs,
      pass:
        m.interDeviceSkewMs === undefined
          ? null
          : m.interDeviceSkewMs <= METRIC_TARGETS.skewMs,
    },
    {
      metric: "throwLatencyMs",
      value: m.throwLatencyMs,
      target: METRIC_TARGETS.throwLatencyMs,
      pass:
        m.throwLatencyMs === undefined
          ? null
          : m.throwLatencyMs <= METRIC_TARGETS.throwLatencyMs,
    },
    {
      metric: "surroundSoakMin",
      value:
        m.surroundSessionMs !== undefined ? m.surroundSessionMs / 60000 : undefined,
      target: METRIC_TARGETS.surroundSoakMin,
      pass:
        m.surroundSessionMs === undefined
          ? null
          : m.surroundSessionMs / 60000 >= METRIC_TARGETS.surroundSoakMin,
    },
    {
      metric: "surroundGlitches",
      value: m.surroundGlitchCount,
      target: 0,
      pass: m.surroundGlitchCount === undefined ? null : m.surroundGlitchCount === 0,
    },
  ];
}

/** Reject any telemetry payload that looks like raw audio. */
export function assertNoRawAudio(payload: unknown): void {
  const json = JSON.stringify(payload);
  if (/"pcm"|"audioSamples"|"Float32Array"|"Int16Array"|base64Audio/i.test(json)) {
    throw new Error("Telemetry must not include raw microphone audio");
  }
  // Heuristic: huge numeric arrays look like PCM
  const walk = (v: unknown): void => {
    if (Array.isArray(v) && v.length > 256 && v.every((x) => typeof x === "number")) {
      throw new Error("Telemetry must not include raw microphone audio");
    }
    if (v && typeof v === "object") {
      for (const val of Object.values(v as Record<string, unknown>)) walk(val);
    }
  };
  walk(payload);
}
