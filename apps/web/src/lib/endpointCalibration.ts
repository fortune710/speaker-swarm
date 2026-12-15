/** Helpers for host-driven speakers (Bluetooth speakers paired to the host computer). */

export const ENDPOINT_PREFIX = "ep:";

export interface CalibSlot {
  nodeId: string;
  hostTimeMs: number;
  rep: number;
}

export interface NativeSlot {
  endpointId: string;
  hostTimeMs: number;
  rep: number;
}

/** The room-wide node id the server gives a speaker. */
export function endpointNodeId(endpointId: string): string {
  return `${ENDPOINT_PREFIX}${endpointId}`;
}

/** The speaker's own id from its node id, or null if the node is not a speaker. */
export function endpointIdFromNodeId(nodeId: string): string | null {
  return nodeId.startsWith(ENDPOINT_PREFIX) && nodeId.length > ENDPOINT_PREFIX.length
    ? nodeId.slice(ENDPOINT_PREFIX.length)
    : null;
}

/**
 * Delays (ms) to apply to the speakers that are playing, from a `latency.state` message:
 * what calibration measured plus the user's trim. Speakers not in `active`, and values
 * that are not finite numbers, are ignored.
 */
export function offsetsFromLatencyState(
  nodes: ReadonlyArray<{ nodeId: string; measuredOutputLatencyMs: number; delayTrimMs: number }>,
  active: readonly string[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const n of nodes) {
    const id = endpointIdFromNodeId(n.nodeId);
    if (id === null || !active.includes(id)) continue;
    const ms = n.measuredOutputLatencyMs + n.delayTrimMs;
    if (Number.isFinite(ms)) out[id] = Math.max(0, ms);
  }
  return out;
}

/**
 * Split a calibration schedule into chirps this browser plays itself and chirps the desktop
 * app must play through a speaker it owns.
 */
export function splitCalibrationSlots(
  schedule: readonly CalibSlot[],
  myNodeId: string | undefined,
  ownedEndpointIds: readonly string[],
): { web: CalibSlot[]; native: NativeSlot[] } {
  const web: CalibSlot[] = [];
  const native: NativeSlot[] = [];
  for (const slot of schedule) {
    if (myNodeId !== undefined && slot.nodeId === myNodeId) {
      web.push(slot);
      continue;
    }
    const id = endpointIdFromNodeId(slot.nodeId);
    if (id !== null && ownedEndpointIds.includes(id)) {
      native.push({ endpointId: id, hostTimeMs: slot.hostTimeMs, rep: slot.rep });
    }
  }
  return { web, native };
}

/** Which speakers got a fresh measurement since `before`. */
export function measurementOutcome(
  endpointIds: readonly string[],
  before: Readonly<Record<string, number | undefined>>,
  after: Readonly<Record<string, number | undefined>>,
): { measured: string[]; missing: string[] } {
  const measured: string[] = [];
  const missing: string[] = [];
  for (const id of endpointIds) {
    const key = endpointNodeId(id);
    const now = after[key];
    (now !== undefined && now !== before[key] ? measured : missing).push(id);
  }
  return { measured, missing };
}

export function missingMicMessage(names: readonly string[]): string {
  return `No microphone heard ${names.join(", ")}. Allow this computer's microphone, or have a phone join the room, then calibrate again.`;
}

/**
 * Only a *new* measurement should replace a delay: if the host nudged a speaker by hand after
 * the last calibration, an unrelated `latency.state` (someone else's trim, a re-broadcast) must
 * not undo that. `seen` maps endpoint id to the last calibration stamp already applied.
 */
export function freshOffsets(
  nodes: ReadonlyArray<{
    nodeId: string;
    measuredOutputLatencyMs: number;
    delayTrimMs: number;
    calibratedAtHostMs?: number;
  }>,
  active: readonly string[],
  seen: Readonly<Record<string, number | undefined>>,
): { offsets: Record<string, number>; seen: Record<string, number | undefined> } {
  const next = { ...seen };
  const offsets: Record<string, number> = {};
  for (const n of nodes) {
    const id = endpointIdFromNodeId(n.nodeId);
    if (id === null || !active.includes(id) || n.calibratedAtHostMs === undefined) continue;
    if (seen[id] === n.calibratedAtHostMs) continue;
    const got = offsetsFromLatencyState([n], [id]);
    if (id in got) {
      offsets[id] = got[id] as number;
      next[id] = n.calibratedAtHostMs;
    }
  }
  return { offsets, seen: next };
}

/**
 * Milliseconds from now until a moment given on the room's host clock. `hostToLocal` maps a
 * host-clock time to this device's clock (after clock sync they differ by seconds or more).
 * Never negative.
 */
export function msUntilHost(
  hostMs: number,
  nowLocalMs: number,
  hostToLocal: (hostMs: number) => number,
): number {
  return Math.max(0, hostToLocal(hostMs) - nowLocalMs);
}
