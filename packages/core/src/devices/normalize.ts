// RED STUB: real implementation lands in the green commit.
export interface LevelObservation {
  emitterNodeId: string;
  receiverNodeId: string;
  levelDb: number;
}

export function computeLevelGains(
  _obs: readonly LevelObservation[],
  _positions: Record<string, { x: number; y: number }>,
  _opts: { maxCutDb?: number; minDistanceM?: number } = {},
): Record<string, number> {
  return {};
}
