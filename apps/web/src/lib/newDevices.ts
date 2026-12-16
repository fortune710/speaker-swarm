export interface SeenNode {
  nodeId: string;
  connected: boolean;
}

export interface PlacedNode {
  nodeId: string;
  calibrated: boolean;
}

/** Fewer than this many calibrated speakers and there is nothing to measure a new one against. */
const MIN_CALIBRATED = 2;

/**
 * Which devices just joined a room that has already been calibrated and so could be placed
 * quickly? Only real devices (not host-driven Bluetooth endpoints, which cannot listen), only
 * ones that were not there before and are not placed yet.
 */
export function newDevicesToOffer(
  before: readonly SeenNode[],
  after: readonly SeenNode[],
  layout: readonly PlacedNode[],
): string[] {
  if (layout.filter((n) => n.calibrated).length < MIN_CALIBRATED) return [];
  const known = new Set(before.map((n) => n.nodeId));
  const placed = new Set(layout.map((n) => n.nodeId));
  return after
    .filter((n) => n.connected && !n.nodeId.startsWith("ep:") && !known.has(n.nodeId) && !placed.has(n.nodeId))
    .map((n) => n.nodeId);
}
