import type { Timers } from "../playback/timers";
import { buildCalibrationSchedule } from "./schedule";

/** Gap between asking nodes to open their mics and the first chirp slot (same as the web host). */
const START_DELAY_MS = 400;

/** Host side of calibration: `calib.prepare`, then `calib.start` with one chirp slot per node. */
export function startHostCalibration(o: {
  send(message: Record<string, unknown>): void;
  nodeIds: string[];
  hostNowMs(): number;
  timers: Timers;
  newId(): string;
}): string | null {
  if (o.nodeIds.length === 0) return null;
  const sessionId = o.newId();
  const { schedule, chirpSpec } = buildCalibrationSchedule(o.nodeIds, o.hostNowMs(), { reps: 1 });
  o.send({ type: "calib.prepare", sessionId });
  o.timers.once(() => o.send({ type: "calib.start", sessionId, schedule, chirpSpec, reps: 1 }), START_DELAY_MS);
  return sessionId;
}
