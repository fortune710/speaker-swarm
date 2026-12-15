import {
  PROTOCOL_VERSION,
  SurroundEngine,
  applyLayoutTransform,
  applySkewWarnings,
  clampTrim,
  computeLevelGains,
  launchThrow,
  mergeManualOverrides,
  renderSpatialMix,
  solveLayout,
  stepTrajectory,
  type CalibMeasurement,
  type DevicePose,
  type LayoutNode,
  type LayoutTransform,
  type LevelObservation,
  type PairMeasurement,
} from "@swarm/core";
import { serverNowMs } from "./config";
import type { Room } from "./Room";
import {
  defaultRoomDurableState,
  type RoomDurableState,
} from "./store/types";

/**
 * In-memory session extras for layout / latency / surround / throws.
 * Durable snapshot is mirrored to StateStore via {@link persistDurable}.
 */
/** Energy older than this counts as stale (the host sends ~15 a second). */
const ENERGY_STALE_MS = 1500;
/** How long the level then takes to fall to zero. */
const ENERGY_FADE_MS = 1000;

export class RoomSessionController {
  durable: RoomDurableState = defaultRoomDurableState();
  private readonly surround = new SurroundEngine();
  private calibMeasurements = new Map<string, CalibMeasurement[]>();
  /** Which accepted report last measured each host-driven speaker, and which one is stamped. */
  private reportSeq = 0;
  private measuredSeq = new Map<string, number>();
  private stampedSeq = new Map<string, number>();
  /** Loudness readings from the latest calibration, latest per emitter/receiver pair. */
  private levelObservations = new Map<string, LevelObservation>();
  /** Active calibration session; reports for other ids are ignored. */
  private activeCalibSessionId: string | null = null;
  /** Untransformed calibrated positions (before flip/rotate). */
  private calibratedBase: LayoutNode[] = [];
  private throws = new Map<
    string,
    {
      throwId: string;
      soundId: string;
      state: ReturnType<typeof launchThrow>;
      lastHostMs: number;
    }
  >();
  /** Latest reading of the music from the host (Energy-Reactive). */
  private energy: { level: number; beatCount: number; atMs: number } | null = null;
  private spatialTimer: ReturnType<typeof setInterval> | null = null;
  private throwRate = new Map<string, { windowStart: number; count: number }>();
  /** Offline detection grace (ms) — used after socket disconnect only. */
  readonly offlineGraceMs = 3000;

  constructor(private readonly room: Room) {}

  async loadFromStore(): Promise<void> {
    const stored = await this.room.store?.getRoomState(this.room.code);
    if (stored) {
      this.durable = stored;
      // layoutNodes are stored post-transform; prefer the persisted
      // untransformed base, else invert the stored transform.
      this.calibratedBase = stored.layoutBase
        ? stored.layoutBase.map(cloneLayoutNode)
        : invertLayoutTransform(
            stored.layoutNodes.map(cloneLayoutNode),
            stored.layoutTransform,
          );
      this.surround.setPreset(stored.surround.presetId);
      this.surround.setIntensity(stored.surround.intensity);
      this.surround.setSpeed(stored.surround.speed);
      if (stored.surround.enabled) {
        this.surround.setEnabled(true, stored.surround.epochHostMs);
      }
    }
  }

  async persistDurable(): Promise<void> {
    await this.room.store?.putRoomState(
      this.room.code,
      this.durable,
      this.room.idleTimeoutMs,
    );
  }

  beginCalibSession(sessionId: string): void {
    this.activeCalibSessionId = sessionId;
    this.calibMeasurements.clear();
    this.levelObservations.clear();
  }

  ingestCalibReport(
    nodeId: string,
    sessionId: string,
    measurements: CalibMeasurement[],
  ): boolean {
    if (!this.activeCalibSessionId || sessionId !== this.activeCalibSessionId) {
      return false;
    }
    const prev = this.calibMeasurements.get(nodeId) ?? [];
    this.calibMeasurements.set(nodeId, [...prev, ...measurements].slice(-128));
    this.reportSeq += 1;
    for (const m of measurements) {
      if (m.levelDb === undefined || !Number.isFinite(m.levelDb)) continue;
      this.levelObservations.set(`${m.emitterNodeId}>${nodeId}`, {
        emitterNodeId: m.emitterNodeId,
        receiverNodeId: nodeId,
        levelDb: m.levelDb,
      });
    }
    for (const m of measurements) {
      if (this.room.isVirtual(m.emitterNodeId)) this.measuredSeq.set(m.emitterNodeId, this.reportSeq);
    }
    this.solveAndBroadcast();
    return true;
  }

  clearCalibSession(): void {
    this.activeCalibSessionId = null;
    this.calibMeasurements.clear();
  }

  solveAndBroadcast(): void {
    const nodeIds = this.room.presenceList().map((n) => n.nodeId);
    const latency = this.durable.latencyByNode;

    // Pass 1: refresh every node's output latency from high-confidence
    // self-loopback samples, so pair corrections below use a complete snapshot.
    let latencyChanged = false;
    for (const [receiverId, measurements] of this.calibMeasurements) {
      for (const m of measurements) {
        if (m.emitterNodeId !== receiverId) continue;
        if (m.confidence < 0.5 || !isFiniteNumber(m.tdoaMs)) continue;
        latency[receiverId] = {
          measuredOutputLatencyMs: Math.max(0, m.tdoaMs),
          delayTrimMs: latency[receiverId]?.delayTrimMs ?? 0,
          sessionId: "calib-loopback",
          calibratedAtHostMs: serverNowMs(),
          skewWarning: false,
        };
        latencyChanged = true;
      }
    }
    // Pass 1b: a speaker the host drives natively cannot hear itself, so its delay comes from
    // the room's microphones. The closest mic has the least flight time, so the smallest
    // confident delay is the best estimate of the speaker's own output latency.
    const virtualBest = new Map<string, number>();
    for (const measurements of this.calibMeasurements.values()) {
      for (const m of measurements) {
        if (!this.room.isVirtual(m.emitterNodeId)) continue;
        if (m.confidence < 0.5 || !isFiniteNumber(m.tdoaMs)) continue;
        const t = Math.max(0, m.tdoaMs);
        const prev = virtualBest.get(m.emitterNodeId);
        if (prev === undefined || t < prev) virtualBest.set(m.emitterNodeId, t);
      }
    }
    for (const [id, ms] of virtualBest) {
      // The stamp marks a measurement, not a solve: a re-solve keeps it, a new report renews it.
      const seq = this.measuredSeq.get(id);
      const existing = latency[id];
      const fresh = existing === undefined || this.stampedSeq.get(id) !== seq;
      if (!fresh && existing.measuredOutputLatencyMs === ms) continue;
      latency[id] = {
        measuredOutputLatencyMs: ms,
        delayTrimMs: existing?.delayTrimMs ?? 0,
        sessionId: "calib-endpoint",
        calibratedAtHostMs: fresh ? serverNowMs() : (existing?.calibratedAtHostMs ?? serverNowMs()),
        skewWarning: false,
      };
      if (seq !== undefined) this.stampedSeq.set(id, seq);
      latencyChanged = true;
    }
    // Clients apply output compensation only from latency.state.
    if (latencyChanged) this.broadcastLatency();

    // Pass 2: pairwise flight-time estimates from each receiver hearing each emitter.
    const rebuilt: PairMeasurement[] = [];
    for (const [receiverId, measurements] of this.calibMeasurements) {
      for (const m of measurements) {
        if (m.emitterNodeId === receiverId) continue;
        if (!isFiniteNumber(m.tdoaMs)) continue;
        const emitterLat = latency[m.emitterNodeId]?.measuredOutputLatencyMs ?? 0;
        rebuilt.push({
          fromId: m.emitterNodeId,
          toId: receiverId,
          delayMs: Math.max(0.1, m.tdoaMs - emitterLat),
          confidence: m.confidence,
        });
      }
    }

    const result = solveLayout({
      nodeIds,
      measurements: rebuilt,
      manualOverrides: this.durable.manualOverrides,
    });
    // Store untransformed base (manuals already merged by solver).
    this.calibratedBase = mergeManualOverrides(result.nodes, this.durable.manualOverrides);
    this.publishLayout(result.mode === "mds" ? "mds" : result.mode);
  }

  private publishLayout(mode: "mds" | "line" | "point" | "empty" | "manual"): void {
    const base =
      this.calibratedBase.length > 0
        ? this.calibratedBase
        : this.durable.layoutNodes.map((n) => ({
            nodeId: n.nodeId,
            position: { ...n.position },
            uncertaintyM: n.uncertaintyM,
            calibrated: n.calibrated,
            manualOverride: n.manualOverride,
          }));
    const withManuals = mergeManualOverrides(base, this.durable.manualOverrides);
    this.durable.layoutBase = withManuals.map(cloneLayoutNode);
    const transformed = applyLayoutTransform(withManuals, this.durable.layoutTransform);
    this.durable.layoutNodes = transformed.map((n) => ({
      nodeId: n.nodeId,
      position: n.position,
      uncertaintyM: n.uncertaintyM,
      calibrated: n.calibrated,
      manualOverride: n.manualOverride,
    }));
    void this.persistDurable();
    this.room.broadcast({
      v: PROTOCOL_VERSION,
      type: "layout.update",
      nodes: this.durable.layoutNodes,
      mode,
      transform: this.durable.layoutTransform,
    });
  }

  overridePosition(nodeId: string, position: { x: number; y: number }): void {
    this.durable.manualOverrides[nodeId] = { ...position };
    const existing = this.durable.layoutNodes.find((n) => n.nodeId === nodeId);
    if (existing) {
      existing.position = { ...position };
      existing.manualOverride = true;
    } else {
      this.durable.layoutNodes.push({
        nodeId,
        position: { ...position },
        uncertaintyM: 0,
        calibrated: false,
        manualOverride: true,
      });
    }
    void this.persistDurable();
    this.room.broadcast({
      v: PROTOCOL_VERSION,
      type: "layout.update",
      nodes: this.durable.layoutNodes,
      mode: "manual",
      transform: this.durable.layoutTransform,
    });
  }

  setTransform(rotationRad: number, flipX: boolean, flipY: boolean): void {
    this.durable.layoutTransform = { rotationRad, flipX, flipY };
    this.publishLayout(this.calibratedBase.length ? "mds" : "manual");
  }

  resetManual(nodeId?: string): void {
    if (nodeId) delete this.durable.manualOverrides[nodeId];
    else this.durable.manualOverrides = {};
    this.solveAndBroadcast();
  }

  reportLatency(
    nodeId: string,
    measuredOutputLatencyMs: number,
    sessionId: string,
  ): void {
    const prev = this.durable.latencyByNode[nodeId];
    this.durable.latencyByNode[nodeId] = {
      measuredOutputLatencyMs,
      delayTrimMs: prev?.delayTrimMs ?? 0,
      sessionId,
      calibratedAtHostMs: serverNowMs(),
      skewWarning: false,
    };
    this.broadcastLatency();
  }

  setDelayTrim(nodeId: string, delayTrimMs: number): void {
    const prev = this.durable.latencyByNode[nodeId] ?? {
      measuredOutputLatencyMs: 0,
      delayTrimMs: 0,
      sessionId: "",
      calibratedAtHostMs: 0,
      skewWarning: false,
    };
    this.durable.latencyByNode[nodeId] = {
      ...prev,
      delayTrimMs: clampTrim(delayTrimMs),
    };
    this.broadcastLatency();
  }

  broadcastLatency(): void {
    const list = Object.entries(this.durable.latencyByNode).map(([nodeId, s]) => ({
      nodeId,
      ...s,
    }));
    const warned = applySkewWarnings(list);
    for (const w of warned) {
      this.durable.latencyByNode[w.nodeId] = {
        measuredOutputLatencyMs: w.measuredOutputLatencyMs,
        delayTrimMs: w.delayTrimMs,
        sessionId: w.sessionId,
        calibratedAtHostMs: w.calibratedAtHostMs,
        skewWarning: w.skewWarning,
      };
    }
    void this.persistDurable();
    this.room.broadcast({
      v: PROTOCOL_VERSION,
      type: "latency.state",
      nodes: warned.map((w) => ({
        nodeId: w.nodeId,
        measuredOutputLatencyMs: w.measuredOutputLatencyMs,
        delayTrimMs: w.delayTrimMs,
        skewWarning: w.skewWarning,
        sessionId: w.sessionId,
        calibratedAtHostMs: w.calibratedAtHostMs,
      })),
    });
  }

  /** Host edits to one speaker: mute, solo, rename, speaker type. Broadcasts the result. */
  setDevice(
    nodeId: string,
    patch: {
      muted?: boolean;
      solo?: boolean;
      displayName?: string;
      speakerType?: "phone" | "tablet" | "laptop" | "bluetooth_speaker";
    },
  ): void {
    const devices = (this.durable.devices ??= {});
    const cur = devices[nodeId] ?? { muted: false, levelGain: 1 };
    devices[nodeId] = {
      ...cur,
      muted: patch.muted ?? cur.muted,
      displayName: patch.displayName ?? cur.displayName,
      speakerType: patch.speakerType ?? cur.speakerType,
    };
    if (patch.solo !== undefined) {
      const solo = new Set(this.durable.soloNodeIds ?? []);
      if (patch.solo) solo.add(nodeId);
      else solo.delete(nodeId);
      this.durable.soloNodeIds = [...solo];
    }
    void this.persistDurable();
    this.broadcastDeviceState();
    const node = this.room.presenceOf(nodeId);
    if (node) {
      this.room.broadcast({ v: PROTOCOL_VERSION, type: "presence.delta", updated: [node] });
    }
  }

  /**
   * "Match volumes": turn louder speakers down using the latest calibration's loudness readings.
   * Returns false when there is nothing to go on (no calibration with levels yet).
   */
  normalizeLevels(): boolean {
    const positions: Record<string, { x: number; y: number }> = {};
    for (const n of this.durable.layoutNodes) positions[n.nodeId] = n.position;
    const gains = computeLevelGains([...this.levelObservations.values()], positions);
    const ids = Object.keys(gains);
    if (ids.length === 0) return false;
    const devices = (this.durable.devices ??= {});
    for (const id of ids) {
      const cur = devices[id] ?? { muted: false, levelGain: 1 };
      devices[id] = { ...cur, levelGain: gains[id]! };
    }
    void this.persistDurable();
    this.broadcastDeviceState();
    return true;
  }

  /** Every speaker's mute / solo / level-match settings, for the audio gate on each device. */
  deviceStateMessage() {
    return {
      v: PROTOCOL_VERSION,
      type: "device.state" as const,
      devices: this.room.presenceList().map((n) => ({
        nodeId: n.nodeId,
        muted: n.muted ?? false,
        solo: n.solo ?? false,
        levelGain: n.levelGain ?? 1,
        speakerType: n.speakerType,
        displayName: n.displayName,
      })),
    };
  }

  broadcastDeviceState(): void {
    this.room.broadcast(this.deviceStateMessage());
  }

  setSurround(patch: {
    enabled?: boolean;
    presetId?: RoomDurableState["surround"]["presetId"];
    intensity?: RoomDurableState["surround"]["intensity"];
    speed?: RoomDurableState["surround"]["speed"];
  }): void {
    const now = serverNowMs();
    if (patch.presetId) {
      this.durable.surround.presetId = patch.presetId;
      this.surround.setPreset(patch.presetId);
    }
    if (patch.intensity) {
      this.durable.surround.intensity = patch.intensity;
      this.surround.setIntensity(patch.intensity);
    }
    if (patch.speed) {
      this.durable.surround.speed = patch.speed;
      this.surround.setSpeed(patch.speed);
    }
    if (patch.enabled !== undefined) {
      this.durable.surround.enabled = patch.enabled;
      this.surround.setEnabled(patch.enabled, now);
      const epoch = this.surround.getState().epochHostMs;
      if (epoch !== null) this.durable.surround.epochHostMs = epoch;
      this.ensureSpatialLoop();
    }
    void this.persistDurable();
    this.room.broadcast({
      v: PROTOCOL_VERSION,
      type: "surround.state",
      ...this.durable.surround,
    });
  }

  ensureSpatialLoop(): void {
    if (this.spatialTimer) return;
    this.spatialTimer = setInterval(() => this.tickSpatial(), 1000 / 30);
  }

  stopSpatialLoop(): void {
    if (this.spatialTimer) {
      clearInterval(this.spatialTimer);
      this.spatialTimer = null;
    }
  }

  /** The host's reading of the music: a few numbers, a dozen or so times a second. */
  setEnergy(level: number, beatCount: number): void {
    this.energy = { level, beatCount, atMs: serverNowMs() };
    this.ensureSpatialLoop();
  }

  /**
   * The latest reading, or silence once the host has gone quiet: the level fades out over a
   * second after the last update so a stopped stream never leaves the emphasis stuck.
   */
  private currentEnergy(now: number): { level: number; beatCount: number } | undefined {
    const e = this.energy;
    if (!e) return undefined;
    const age = now - e.atMs;
    if (age <= ENERGY_STALE_MS) return { level: e.level, beatCount: e.beatCount };
    const fade = 1 - (age - ENERGY_STALE_MS) / ENERGY_FADE_MS;
    return { level: fade > 0 ? e.level * fade : 0, beatCount: e.beatCount };
  }

  tickSpatial(): void {
    const now = serverNowMs();
    const devices = this.devicePoses();

    // Advance throws
    for (const [id, t] of this.throws) {
      const dt = Math.max(0.001, (now - t.lastHostMs) / 1000);
      t.state = stepTrajectory(t.state, dt, {
        bounds: roomBounds(this.durable.layoutNodes),
      });
      t.lastHostMs = now;
      // Per-device mix for this throw so its sound moves between speakers.
      const mixes = renderSpatialMix(
        { id: t.throwId, position: t.state.position, velocity: t.state.velocity },
        devices,
      );
      this.room.broadcast({
        v: PROTOCOL_VERSION,
        type: "throw.state",
        throwId: t.throwId,
        soundId: t.soundId,
        position: t.state.position,
        velocity: t.state.velocity,
        energy: t.state.energy,
        alive: t.state.alive,
        hostTimeMs: now,
        mixes,
      });
      if (!t.state.alive) this.throws.delete(id);
    }

    if (this.durable.surround.enabled || this.surround.enableMix(now) > 0) {
      const frame = this.surround.tick(now, devices, this.currentEnergy(now));
      this.room.broadcast({
        v: PROTOCOL_VERSION,
        type: "spatial.frame",
        hostTimeMs: now,
        soundId: "surround",
        position: frame.soundPosition,
        mixes: frame.mixes,
      });
    } else if (this.throws.size === 0) {
      // idle — can stop loop later; keep for now for health
    }
  }

  /**
   * Speaker poses for spatial rendering. Connected = present in the live socket
   * map (lastSeenMs is not refreshed by clock.ping). Connected nodes without a
   * layout position (e.g. joined after calibration) get a fallback position at
   * the centroid of placed nodes so they still receive a mix.
   */
  devicePoses(): DevicePose[] {
    const placed = this.durable.layoutNodes;
    const devices: DevicePose[] = placed.map((n) => ({
      nodeId: n.nodeId,
      position: n.position,
      active: Boolean(this.room.get(n.nodeId)),
      speakerType: this.room.speakerTypeOf(n.nodeId),
    }));
    const placedIds = new Set(placed.map((n) => n.nodeId));
    const fallback = placed.length
      ? {
          x: placed.reduce((a, n) => a + n.position.x, 0) / placed.length,
          y: placed.reduce((a, n) => a + n.position.y, 0) / placed.length,
        }
      : { x: 0, y: 0 };
    for (const p of this.room.presenceList()) {
      if (placedIds.has(p.nodeId)) continue;
      devices.push({
        nodeId: p.nodeId,
        position: { ...fallback },
        active: true,
        speakerType: this.room.speakerTypeOf(p.nodeId),
      });
    }
    return devices;
  }

  allowThrow(nodeId: string): boolean {
    if (!this.room.throwAllowed) return false;
    const now = serverNowMs();
    const bucket = this.throwRate.get(nodeId) ?? { windowStart: now, count: 0 };
    if (now - bucket.windowStart > 1000) {
      bucket.windowStart = now;
      bucket.count = 0;
    }
    bucket.count += 1;
    this.throwRate.set(nodeId, bucket);
    return bucket.count <= 4; // rate limit: 4 throws / sec / user
  }

  startThrow(
    fromNodeId: string,
    soundId: string,
    origin: { x: number; y: number },
    velocity: { x: number; y: number },
    targetNodeId: string | undefined,
    hostTimeMs: number,
  ): void {
    if (!this.allowThrow(fromNodeId)) return;
    const throwId = `${fromNodeId}-${hostTimeMs}`;
    const target = targetNodeId
      ? this.durable.layoutNodes.find((n) => n.nodeId === targetNodeId)?.position
      : undefined;
    const state = launchThrow({ origin, velocity, target });
    this.throws.set(throwId, { throwId, soundId, state, lastHostMs: hostTimeMs });
    this.ensureSpatialLoop();
    const mixes = renderSpatialMix(
      { id: throwId, position: state.position, velocity: state.velocity },
      this.devicePoses(),
    );
    this.room.broadcast({
      v: PROTOCOL_VERSION,
      type: "throw.state",
      throwId,
      soundId,
      position: state.position,
      velocity: state.velocity,
      energy: state.energy,
      alive: state.alive,
      hostTimeMs,
      mixes,
    });
  }

  snapshotLayoutNodes(): LayoutNode[] {
    return this.durable.layoutNodes.map((n) => ({
      nodeId: n.nodeId,
      position: { ...n.position },
      uncertaintyM: n.uncertaintyM,
      calibrated: n.calibrated,
      manualOverride: n.manualOverride,
    }));
  }
}

function isFiniteNumber(v: number | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function cloneLayoutNode(n: RoomDurableState["layoutNodes"][number]): LayoutNode {
  return {
    nodeId: n.nodeId,
    position: { ...n.position },
    uncertaintyM: n.uncertaintyM,
    calibrated: n.calibrated,
    manualOverride: n.manualOverride,
  };
}

/** Inverse of applyLayoutTransform (which rotates, then flips). */
function invertLayoutTransform(nodes: LayoutNode[], t: LayoutTransform): LayoutNode[] {
  const c = Math.cos(-t.rotationRad);
  const s = Math.sin(-t.rotationRad);
  return nodes.map((n) => {
    let { x, y } = n.position;
    if (t.flipX) x = -x;
    if (t.flipY) y = -y;
    return { ...n, position: { x: x * c - y * s, y: x * s + y * c } };
  });
}

function roomBounds(nodes: RoomDurableState["layoutNodes"]) {
  if (nodes.length === 0) return undefined;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.position.x);
    maxX = Math.max(maxX, n.position.x);
    minY = Math.min(minY, n.position.y);
    maxY = Math.max(maxY, n.position.y);
  }
  const pad = 0.5;
  return {
    minX: minX - pad,
    maxX: maxX + pad,
    minY: minY - pad,
    maxY: maxY + pad,
  };
}
