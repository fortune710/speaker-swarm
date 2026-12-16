import type { Vec2 } from "../solver/types";
import type { DevicePose } from "../spatial/types";

export type SurroundIntensity = "subtle" | "balanced" | "dramatic";
export type SurroundSpeed = "slow" | "medium" | "dynamic";
export type SurroundPresetId = "noop" | "gentle_drift" | "room_orbit" | "zone_split" | "energy_reactive";

/**
 * Numeric mappings for Intensity and Speed (DEF-209).
 *
 * Intensity → modulation depth (0–1) and minimum gain floor.
 * Speed → orbit/drift period in seconds.
 */
export const INTENSITY_PARAMS: Record<
  SurroundIntensity,
  { depth: number; floor: number }
> = {
  subtle: { depth: 0.25, floor: 0.3 },
  balanced: { depth: 0.5, floor: 0.25 },
  dramatic: { depth: 0.85, floor: 0.2 },
};

export const SPEED_PARAMS: Record<SurroundSpeed, { periodSec: number }> = {
  slow: { periodSec: 24 },
  medium: { periodSec: 12 },
  dynamic: { periodSec: 6 },
};

export interface SurroundPresetContext {
  /** Shared host time in ms (monotonic server clock). */
  hostTimeMs: number;
  /** Session start host time for deterministic phase. */
  epochHostMs: number;
  devices: DevicePose[];
  intensity: SurroundIntensity;
  speed: SurroundSpeed;
  /** 0–1 ramp when toggling on/off. */
  enableMix: number;
  /** What the music is doing right now, if the host reports it (Energy-Reactive only). */
  energy?: EnergyState;
}

/** The host's latest reading of the music, as the server hands it to presets. */
export interface EnergyState {
  /** Smoothed loudness 0–1. */
  level: number;
  /** Beats so far; each new beat moves the emphasis on to the next speaker. */
  beatCount: number;
}

export interface SurroundPresetSample {
  /** Virtual sound-object position in room coordinates. */
  position: Vec2;
  velocity: Vec2;
}

/**
 * Pluggable surround preset interface (shared by P1-19 and Phase 2).
 * Presets are pure functions of shared time so all nodes stay coherent.
 */
export interface SurroundPreset {
  readonly id: SurroundPresetId;
  readonly label: string;
  sample(ctx: SurroundPresetContext): SurroundPresetSample;
  /**
   * Zone presets split the sound into a bass band and a mid/high band and choose who plays the
   * bass. Presets without it send one broadband gain per node, exactly as before.
   */
  zones?(ctx: SurroundPresetContext): { bassNodeIds: string[] };
}

/** Speaker types that can reproduce bass (phones and tablets cannot). */
export const BASS_CAPABLE: ReadonlySet<NonNullable<DevicePose["speakerType"]>> = new Set([
  "laptop",
  "bluetooth_speaker",
]);

/** Sample no-op preset — holds emphasis at room centroid. */
export const noopPreset: SurroundPreset = {
  id: "noop",
  label: "No-op",
  sample(ctx) {
    const c = centroid(ctx.devices);
    return { position: c, velocity: { x: 0, y: 0 } };
  },
};

/** Gentle Drift / AirPod Flow: slow organic L↔R and front↔back emphasis. */
export const gentleDriftPreset: SurroundPreset = {
  id: "gentle_drift",
  label: "Gentle Drift",
  sample(ctx) {
    const { depth } = INTENSITY_PARAMS[ctx.intensity];
    const { periodSec } = SPEED_PARAMS[ctx.speed];
    // Motion phase follows elapsed host time only; enableMix fades gains, not phase.
    const t = (ctx.hostTimeMs - ctx.epochHostMs) / 1000;
    const c = centroid(ctx.devices);
    const span = roomSpan(ctx.devices);
    const wx = (Math.PI * 2) / periodSec;
    const wy = (Math.PI * 2) / (periodSec * 1.37);
    const x = c.x + Math.sin(wx * t) * span.x * 0.35 * depth;
    const y = c.y + Math.sin(wy * t + 0.7) * span.y * 0.35 * depth;
    const vx = Math.cos(wx * t) * wx * span.x * 0.35 * depth;
    const vy = Math.cos(wy * t + 0.7) * wy * span.y * 0.35 * depth;
    return { position: { x, y }, velocity: { x: vx, y: vy } };
  },
};

/** Room Orbit: virtual source circles the convex hull perimeter. */
export const roomOrbitPreset: SurroundPreset = {
  id: "room_orbit",
  label: "Room Orbit",
  sample(ctx) {
    const { depth } = INTENSITY_PARAMS[ctx.intensity];
    const { periodSec } = SPEED_PARAMS[ctx.speed];
    const t = (ctx.hostTimeMs - ctx.epochHostMs) / 1000;
    const hull = convexHull(ctx.devices.map((d) => d.position));
    if (hull.length === 0) {
      return { position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 } };
    }
    const peri = perimeterLength(hull);
    const u = ((t / periodSec) % 1 + 1) % 1;
    const along = u * peri;
    const { point, tangent } = pointAlongPolygon(hull, along);
    const c = centroid(ctx.devices);
    // Pull toward centroid slightly when depth is low (subtle stays inward).
    const mix = 0.35 + 0.65 * depth;
    const position = {
      x: c.x + (point.x - c.x) * mix,
      y: c.y + (point.y - c.y) * mix,
    };
    const speed = peri / periodSec;
    return {
      position,
      velocity: { x: tangent.x * speed * mix, y: tangent.y * speed * mix },
    };
  },
};

/**
 * Smart Zone Split: bass stays put on the speakers that can carry it (laptops, Bluetooth
 * speakers) while mids and highs drift across every speaker with Gentle Drift motion.
 */
export const zoneSplitPreset: SurroundPreset = {
  id: "zone_split",
  label: "Smart Zone Split",
  sample: (ctx) => gentleDriftPreset.sample(ctx),
  zones: (ctx) => ({
    bassNodeIds: ctx.devices
      .filter((d) => d.active && d.speakerType !== undefined && BASS_CAPABLE.has(d.speakerType))
      .map((d) => d.nodeId),
  }),
};

/**
 * Energy-Reactive: the emphasis follows the music. In quiet parts it rests in the middle of the
 * room; as the music gets louder it reaches toward the speakers and drifts, and every beat hands
 * it to the next speaker. Intensity sets how far it reaches, Speed how fast the drift moves.
 */
export const energyReactivePreset: SurroundPreset = {
  id: "energy_reactive",
  label: "Energy-Reactive",
  sample(ctx) {
    const level = Math.min(1, Math.max(0, ctx.energy?.level ?? 0));
    const { depth } = INTENSITY_PARAMS[ctx.intensity];
    const c = centroid(ctx.devices);
    const drift = gentleDriftPreset.sample(ctx);
    const active = ctx.devices.filter((d) => d.active);
    let x = c.x;
    let y = c.y;
    if (active.length > 0) {
      const beat = Math.max(0, Math.floor(ctx.energy?.beatCount ?? 0));
      const target = active[beat % active.length]!.position;
      const reach = level * (0.4 + 0.6 * depth);
      x += (target.x - c.x) * reach;
      y += (target.y - c.y) * reach;
    }
    // A little drift keeps it alive between beats; it fades with the level, so silence is still.
    const k = level * 0.3;
    return {
      position: { x: x + (drift.position.x - c.x) * k, y: y + (drift.position.y - c.y) * k },
      velocity: { x: drift.velocity.x * k, y: drift.velocity.y * k },
    };
  },
};

export const PRESETS: Record<SurroundPresetId, SurroundPreset> = {
  noop: noopPreset,
  gentle_drift: gentleDriftPreset,
  room_orbit: roomOrbitPreset,
  zone_split: zoneSplitPreset,
  energy_reactive: energyReactivePreset,
};

export function centroid(devices: DevicePose[]): Vec2 {
  const active = devices.filter((d) => d.active);
  if (active.length === 0) return { x: 0, y: 0 };
  const s = active.reduce(
    (a, d) => ({ x: a.x + d.position.x, y: a.y + d.position.y }),
    { x: 0, y: 0 },
  );
  return { x: s.x / active.length, y: s.y / active.length };
}

function roomSpan(devices: DevicePose[]): Vec2 {
  const active = devices.filter((d) => d.active);
  if (active.length === 0) return { x: 1, y: 1 };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const d of active) {
    minX = Math.min(minX, d.position.x);
    maxX = Math.max(maxX, d.position.x);
    minY = Math.min(minY, d.position.y);
    maxY = Math.max(maxY, d.position.y);
  }
  return { x: Math.max(1, maxX - minX), y: Math.max(1, maxY - minY) };
}

/** Andrew's monotone chain convex hull. */
export function convexHull(points: Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  if (pts.length <= 1) return pts.map((p) => ({ ...p }));
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper].map((p) => ({ ...p }));
}

function perimeterLength(poly: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return s || 1;
}

function pointAlongPolygon(
  poly: Vec2[],
  along: number,
): { point: Vec2; tangent: Vec2 } {
  let rem = ((along % perimeterLength(poly)) + perimeterLength(poly)) % perimeterLength(poly);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1e-9;
    if (rem <= len) {
      const t = rem / len;
      const tangent = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
      return {
        point: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
        tangent,
      };
    }
    rem -= len;
  }
  return { point: { ...poly[0]! }, tangent: { x: 1, y: 0 } };
}
