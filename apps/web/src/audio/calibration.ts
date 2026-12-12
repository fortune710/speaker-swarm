import { defaultChirpSpec, type ChirpSpec } from "@swarm/core";

export interface CalibScheduleSlot {
  nodeId: string;
  hostTimeMs: number;
  rep: number;
}

/**
 * Build absolute host-time slots for up to 15 nodes in <10 s.
 * ~300 ms chirp + ~150 ms guard ≈ 450 ms/slot; 15 * 450 = 6.75 s (+ reps).
 */
export function buildCalibrationSchedule(
  nodeIds: string[],
  startHostMs: number,
  opts: {
    chirpMs?: number;
    guardMs?: number;
    reps?: number;
    prepLeadMs?: number;
  } = {},
): { schedule: CalibScheduleSlot[]; chirpSpec: ChirpSpec; totalMs: number } {
  const chirpMs = opts.chirpMs ?? 300;
  const guardMs = opts.guardMs ?? 150;
  const reps = opts.reps ?? 1;
  const prepLeadMs = opts.prepLeadMs ?? 500;
  const slotMs = chirpMs + guardMs;
  const schedule: CalibScheduleSlot[] = [];
  let t = startHostMs + prepLeadMs;
  for (let rep = 0; rep < reps; rep++) {
    for (const nodeId of nodeIds) {
      schedule.push({ nodeId, hostTimeMs: t, rep });
      t += slotMs;
    }
  }
  return {
    schedule,
    chirpSpec: defaultChirpSpec(),
    totalMs: t - startHostMs,
  };
}
