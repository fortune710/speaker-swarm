import type { Vec2 } from "../solver/types";

export interface TrajectoryState {
  position: Vec2;
  velocity: Vec2;
  /** 0–1 remaining energy / amplitude envelope. */
  energy: number;
  alive: boolean;
}

export interface TrajectoryOptions {
  /** Linear friction coefficient (1/s). */
  friction?: number;
  /** Energy decay rate (1/s). */
  energyDecay?: number;
  /** Stop when speed below this (m/s). */
  stopSpeed?: number;
  /** Axis-aligned room bounds for wall bounce (optional). */
  bounds?: { minX: number; minY: number; maxX: number; maxY: number };
  /** Coefficient of restitution for wall bounce. */
  restitution?: number;
}

const DEFAULTS: Required<Omit<TrajectoryOptions, "bounds">> & {
  bounds: TrajectoryOptions["bounds"];
} = {
  friction: 0.35,
  energyDecay: 0.15,
  stopSpeed: 0.05,
  restitution: 0.85,
  bounds: undefined,
};

/**
 * Pure 2D trajectory step. Deterministic given state + dt.
 */
export function stepTrajectory(
  state: TrajectoryState,
  dtSec: number,
  options: TrajectoryOptions = {},
): TrajectoryState {
  if (!state.alive) return { ...state, position: { ...state.position }, velocity: { ...state.velocity } };
  const opts = { ...DEFAULTS, ...options };
  let vx = state.velocity.x;
  let vy = state.velocity.y;
  const damp = Math.exp(-opts.friction * dtSec);
  vx *= damp;
  vy *= damp;
  let x = state.position.x + vx * dtSec;
  let y = state.position.y + vy * dtSec;

  if (opts.bounds) {
    const b = opts.bounds;
    if (x < b.minX) {
      x = b.minX + (b.minX - x);
      vx = Math.abs(vx) * opts.restitution;
    } else if (x > b.maxX) {
      x = b.maxX - (x - b.maxX);
      vx = -Math.abs(vx) * opts.restitution;
    }
    if (y < b.minY) {
      y = b.minY + (b.minY - y);
      vy = Math.abs(vy) * opts.restitution;
    } else if (y > b.maxY) {
      y = b.maxY - (y - b.maxY);
      vy = -Math.abs(vy) * opts.restitution;
    }
  }

  const energy = state.energy * Math.exp(-opts.energyDecay * dtSec);
  const speed = Math.hypot(vx, vy);
  const alive = energy > 0.02 && speed >= opts.stopSpeed;
  return {
    position: { x, y },
    velocity: { x: vx, y: vy },
    energy: alive ? energy : 0,
    alive,
  };
}

export interface ThrowIntent {
  origin: Vec2;
  /** Launch velocity m/s. */
  velocity: Vec2;
  /** Optional snap target device position. */
  target?: Vec2;
}

/** Build initial trajectory from a swipe/flick gesture. */
export function launchThrow(intent: ThrowIntent, energy = 1): TrajectoryState {
  let velocity = { ...intent.velocity };
  if (intent.target) {
    const dx = intent.target.x - intent.origin.x;
    const dy = intent.target.y - intent.origin.y;
    const len = Math.hypot(dx, dy) || 1;
    const speed = Math.hypot(velocity.x, velocity.y);
    velocity = { x: (dx / len) * speed, y: (dy / len) * speed };
  }
  return {
    position: { ...intent.origin },
    velocity,
    energy,
    alive: true,
  };
}

/**
 * Map screen swipe (pixels, ms) to world velocity using map scale (m/px).
 */
export function swipeToVelocity(
  dxPx: number,
  dyPx: number,
  dtMs: number,
  metersPerPixel: number,
  gain = 1.8,
): Vec2 {
  const dt = Math.max(16, dtMs) / 1000;
  return {
    x: ((dxPx * metersPerPixel) / dt) * gain,
    y: ((dyPx * metersPerPixel) / dt) * gain,
  };
}

/** Pick nearest device along a ray from origin in direction of velocity. */
export function flickTargetDevice(
  origin: Vec2,
  direction: Vec2,
  devices: { nodeId: string; position: Vec2 }[],
  maxAngleDeg = 35,
): string | null {
  const dirLen = Math.hypot(direction.x, direction.y) || 1;
  const ux = direction.x / dirLen;
  const uy = direction.y / dirLen;
  let best: { id: string; score: number } | null = null;
  for (const d of devices) {
    const dx = d.position.x - origin.x;
    const dy = d.position.y - origin.y;
    const dist = Math.hypot(dx, dy) || 1e-9;
    const cos = (dx * ux + dy * uy) / dist;
    const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    if (angle > maxAngleDeg) continue;
    const score = dist / Math.max(0.15, cos); // prefer forward + near
    if (!best || score < best.score) best = { id: d.nodeId, score };
  }
  return best?.id ?? null;
}
