import {
  PROTOCOL_VERSION,
  SurroundEngine,
  applyLayoutTransform,
  applySkewWarnings,
  clampTrim,
  launchThrow,
  mergeManualOverrides,
  solveLayout,
  stepTrajectory,
  type CalibMeasurement,
  type LayoutNode,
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
export class RoomSessionController {
  durable: RoomDurableState = defaultRoomDurableState();
  private readonly surround = new SurroundEngine();
  private calibMeasurements = new Map<string, CalibMeasurement[]>();
  private throws = new Map<
    string,
    {
      throwId: string;
      soundId: string;
      state: ReturnType<typeof launchThrow>;
      lastHostMs: number;
    }
  >();
  private spatialTimer: ReturnType<typeof setInterval> | null = null;
  private throwRate = new Map<string, { windowStart: number; count: number }>();
  /** Offline detection grace (ms). */
  readonly offlineGraceMs = 3000;

  constructor(private readonly room: Room) {}

  async loadFromStore(): Promise<void> {
    const stored = await this.room.store?.getRoomState(this.room.code);
    if (stored) {
      this.durable = stored;
      this.surround.setPreset(stored.surround.presetId);
      this.surround.setIntensity(stored.surround.intensity);
      this.surround.setSpeed(stored.surround.speed);
      if (stored.surround.enabled) {
        this.surround.setEnabled(true, stored.surround.epochHostMs || serverNowMs());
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

  ingestCalibReport(nodeId: string, measurements: CalibMeasurement[]): void {
    const prev = this.calibMeasurements.get(nodeId) ?? [];
    this.calibMeasurements.set(nodeId, [...prev, ...measurements].slice(-128));
    this.solveAndBroadcast();
  }

  clearCalibSession(): void {
    this.calibMeasurements.clear();
  }

  solveAndBroadcast(): void {
    const nodeIds = this.room.presenceList().map((n) => n.nodeId);
    const latency = this.durable.latencyByNode;

    // Pairwise flight-time estimates from each receiver hearing each emitter.
    // Self-loopback samples update latency separately via latency.report.
    const rebuilt: PairMeasurement[] = [];
    for (const [receiverId, measurements] of this.calibMeasurements) {
      for (const m of measurements) {
        if (m.emitterNodeId === receiverId) {
          // Self-loopback → refresh output latency when confidence is high
          if (m.confidence >= 0.5 && m.tdoaMs !== undefined) {
            this.durable.latencyByNode[receiverId] = {
              measuredOutputLatencyMs: Math.max(0, m.tdoaMs),
              delayTrimMs: latency[receiverId]?.delayTrimMs ?? 0,
              sessionId: "calib-loopback",
              calibratedAtHostMs: serverNowMs(),
              skewWarning: false,
            };
          }
          continue;
        }
        if (m.tdoaMs === undefined) continue;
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
    const transformed = applyLayoutTransform(result.nodes, this.durable.layoutTransform);
    const merged = mergeManualOverrides(transformed, this.durable.manualOverrides);
    this.durable.layoutNodes = merged.map((n) => ({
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
      mode: result.mode === "mds" ? "mds" : result.mode,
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
    // Re-apply on calibrated base without manuals? Keep manuals in room coords after transform.
    void this.persistDurable();
    this.room.broadcast({
      v: PROTOCOL_VERSION,
      type: "layout.update",
      nodes: this.durable.layoutNodes,
      transform: this.durable.layoutTransform,
    });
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
      if (patch.enabled) this.durable.surround.epochHostMs = now;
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

  tickSpatial(): void {
    const now = serverNowMs();
    const devices = this.durable.layoutNodes.map((n) => {
      const presence = this.room.get(n.nodeId);
      const healthOk = !presence || presence.lastSeenMs > now - this.offlineGraceMs;
      return {
        nodeId: n.nodeId,
        position: n.position,
        active: Boolean(presence) && healthOk,
      };
    });

    // Advance throws
    for (const [id, t] of this.throws) {
      const dt = Math.max(0.001, (now - t.lastHostMs) / 1000);
      t.state = stepTrajectory(t.state, dt, {
        bounds: roomBounds(this.durable.layoutNodes),
      });
      t.lastHostMs = now;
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
      });
      if (!t.state.alive) this.throws.delete(id);
    }

    if (this.durable.surround.enabled || this.surround.enableMix(now) > 0) {
      const frame = this.surround.tick(now, devices);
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
