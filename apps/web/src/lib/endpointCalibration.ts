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
  void endpointId;
  throw new Error("not implemented");
}

/** The speaker's own id from its node id, or null if the node is not a speaker. */
export function endpointIdFromNodeId(nodeId: string): string | null {
  void nodeId;
  throw new Error("not implemented");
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
  void nodes;
  void active;
  throw new Error("not implemented");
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
  void schedule;
  void myNodeId;
  void ownedEndpointIds;
  throw new Error("not implemented");
}

/** Which speakers got a fresh measurement since `before`. */
export function measurementOutcome(
  endpointIds: readonly string[],
  before: Readonly<Record<string, number | undefined>>,
  after: Readonly<Record<string, number | undefined>>,
): { measured: string[]; missing: string[] } {
  void endpointIds;
  void before;
  void after;
  throw new Error("not implemented");
}

export function missingMicMessage(names: readonly string[]): string {
  void names;
  throw new Error("not implemented");
}
