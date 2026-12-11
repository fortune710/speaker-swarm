export interface Vec2 {
  x: number;
  y: number;
}

export interface LayoutNode {
  nodeId: string;
  position: Vec2;
  /** 1σ positional uncertainty in meters (approximate). */
  uncertaintyM: number;
  /** True when position comes from a calibrated solve (not fallback/manual). */
  calibrated: boolean;
  /** Manual override locks this node against automatic solver updates. */
  manualOverride?: boolean;
}

export interface PairMeasurement {
  /** Emitting / reference node. */
  fromId: string;
  /** Receiving node. */
  toId: string;
  /**
   * Acoustic one-way delay in ms after removing known clock/output latency
   * offsets. Prefer ToA-derived distance when available.
   */
  delayMs: number;
  /** Optional explicit distance override (meters). */
  distanceM?: number;
  /** 0–1 confidence; low values are down-weighted. */
  confidence: number;
}

export interface SolveOptions {
  temperatureC?: number;
  /** Max Levenberg–Marquardt iterations. */
  maxIterations?: number;
  /** Huber robust loss scale in meters. */
  huberDeltaM?: number;
  /** Stop when relative residual improvement falls below this. */
  tol?: number;
}

export interface SolveResult {
  nodes: LayoutNode[];
  /** Median residual (m) across used pairs. */
  medianResidualM: number;
  /** Wall-clock solve duration (ms). */
  solveTimeMs: number;
  /** How the layout was produced. */
  mode: "mds" | "line" | "point" | "empty";
  /** Mirror / rotation ambiguity note for UI. */
  ambiguityNote?: string;
}

export interface LayoutTransform {
  /** Radians, counterclockwise. */
  rotationRad: number;
  /** Flip across X axis after rotation. */
  flipX: boolean;
  /** Flip across Y axis after rotation. */
  flipY: boolean;
}
