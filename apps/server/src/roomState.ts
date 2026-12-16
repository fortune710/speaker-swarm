import {
  PROTOCOL_VERSION,
  SurroundEngine,
  applyLayoutTransform,
  applySkewWarnings,
  buildSingleDeviceSchedule,
  applySpotlight,
  clampTrim,
  flickTargetDevice,
  spotlightDurationMs,
  spotlightEnvelope,
  SPOTLIGHT_TIMING,
  delayMsToMeters,
  placeDevice,
  type PlacementAnchor,
  computeLevelGains,
  launchThrow,
  mergeManualOverrides,
  renderSpatialMix,
  solveLayout,
  stepTrajectory,
  type AnyMessage,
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

/** Where on the ramp the envelope has this value (inverse of the smoothstep ramp), in ms. */
function rampPositionMs(env: number): number {
  const e = Math.min(1, Math.max(0, env));
  let lo = 0;
  let hi: number = SPOTLIGHT_TIMING.rampMs;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (spotlightEnvelope(mid) < e) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
/** `throw.intent` with this sound hands the spotlight to a speaker instead of throwing a sound. */
const PROGRAM_SOUND_ID = "program";
/** How long the speaker that loses the spotlight takes to ease back to the room's mix. */
const SPOTLIGHT_HANDOVER_MS = 600;
/** After a full run is cancelled, wait this long (chirp length plus hand-over and output delay) before a quick one. */
const FULL_CALIB_SETTLE_MS = 1500;
/** A full calibration is treated as running this long after it starts, unless cancelled. */
const FULL_CALIB_WINDOW_MS = 30_000;
/** How long a quick calibration waits for devices to say they are listening. */
const SINGLE_READY_TIMEOUT_MS = 3000;
/** After the last chirp, how long reports can still arrive before the session is closed. */
const SINGLE_REPORT_GRACE_MS = 2500;
/** Energy older than this counts as stale (the host sends ~15 a second). */
const ENERGY_STALE_MS = 1500;
/** How long the level then takes to fall to zero. */
const ENERGY_FADE_MS = 1000;

/**
 * In-memory session extras for layout / latency / surround / throws.
 * Durable snapshot is mirrored to StateStore via {@link persistDurable}.
 */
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
  /** When the running full calibration began; a quick one waits for it (a full one has no end message). */
  private fullCalibStartedMs = 0;
  /** When a full run was last cancelled: chirps already handed to a speaker may still sound. */
  private fullCalibEndedMs = Number.NEGATIVE_INFINITY;
  /** Hand-off spotlight in progress (DEF-232): who has it and since when. */
  private spotlight: { targetIds: string[]; startedMs: number } | null = null;
  /** The speaker a swipe just took the spotlight from: its emphasis eases out instead of snapping off. */
  private fadingSpotlights: Array<{ targetIds: string[]; fromEnv: number; atMs: number }> = [];
  /** A quick one-device calibration in progress (DEF-231). */
  private single: {
    sessionId: string;
    targetId: string;
    requesterId: string;
    participants: Set<string>;
    ready: Set<string>;
    started: boolean;
    /** Whether a position was published; if not, the host is told when the session ends. */
    placed: boolean;
    timers: Array<ReturnType<typeof setTimeout>>;
  } | null = null;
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

  /** A quick calibration is running; a full one must wait (and vice versa is refused below). */
  /** Is this the running session (full or quick)? Stale starts and cancels are not relayed. */
  isCurrentCalibSession(sessionId: string): boolean {
    return this.activeCalibSessionId === sessionId || this.single?.sessionId === sessionId;
  }

  calibrationBusy(): boolean {
    return this.single !== null;
  }

  beginCalibSession(sessionId: string, opts: { keepLevels?: boolean } = {}): void {
    this.activeCalibSessionId = sessionId;
    this.fullCalibStartedMs = serverNowMs();
    this.calibMeasurements.clear();
    // A quick calibration must not wipe the room-wide readings "Match volumes" relies on.
    if (!opts.keepLevels) this.levelObservations.clear();
  }

  /** End the session with this id (full or quick). False when it is not the running one. */
  cancelCalibSession(sessionId: string): boolean {
    if (this.single?.sessionId === sessionId) {
      this.endSingle();
      return true;
    }
    if (this.activeCalibSessionId !== sessionId) return false;
    this.fullCalibEndedMs = serverNowMs();
    this.clearCalibSession();
    return true;
  }

  /**
   * Measure one speaker only: it chirps, up to three well-placed speakers listen, and just its
   * dot moves. Everyone else is left alone, so music can keep playing. Returns an error message
   * for the host when it cannot be done.
   */
  startSingleCalibration(
    targetId: string,
    requesterId: string,
  ): { ok: true } | { ok: false; message: string } {
    const target = this.room.get(targetId);
    if (!target || this.room.isVirtual(targetId)) {
      return { ok: false, message: "That speaker cannot listen, so it cannot be calibrated this way" };
    }
    if (this.single) return { ok: false, message: "A quick calibration is already running" };
    if (serverNowMs() - this.fullCalibEndedMs < FULL_CALIB_SETTLE_MS) {
      // A chirp of the cancelled run may still be sounding on a speaker; measure after it fades.
      return { ok: false, message: "The previous calibration is still settling; try again in a moment" };
    }
    if (this.activeCalibSessionId && serverNowMs() - this.fullCalibStartedMs < FULL_CALIB_WINDOW_MS) {
      return { ok: false, message: "A full calibration is running; try again when it finishes" };
    }

    this.seedCalibratedBase();
    const anchors = this.pickAnchors(targetId);
    if (anchors.length < 2) {
      return {
        ok: false,
        message: "Calibrate the room first: at least two other placed devices are needed to locate this one",
      };
    }
    const sessionId = `single-${Date.now().toString(36)}-${targetId}`;
    // A full session that is past its window is over: drop its id so its late cancel is ignored.
    this.activeCalibSessionId = null;
    this.fullCalibStartedMs = 0;
    this.calibMeasurements.clear(); // readings of the old full run must not feed this placement
    const participants = new Set([targetId, ...anchors]);
    const s = {
      sessionId,
      targetId,
      requesterId,
      participants,
      ready: new Set<string>(),
      started: false,
      placed: false,
      timers: [] as Array<ReturnType<typeof setTimeout>>,
    };
    this.single = s;
    for (const id of participants) {
      this.room.send(id, { v: PROTOCOL_VERSION, type: "calib.prepare", sessionId });
    }
    // Do not wait forever for a device that never answers.
    s.timers.push(setTimeout(() => this.beginSingleChirps(true), SINGLE_READY_TIMEOUT_MS));
    return { ok: true };
  }

  /** A participant answered the prepare request. Returns true when this was a quick calibration. */
  onCalibReady(nodeId: string, sessionId: string, mic: "ok" | "denied" | "error"): boolean {
    const s = this.single;
    if (!s || s.sessionId !== sessionId) return false;
    if (!s.participants.has(nodeId)) return true;
    if (mic !== "ok") {
      if (nodeId === s.targetId) {
        this.failSingle("That device's microphone is not available, so it cannot be calibrated");
        return true;
      }
      s.participants.delete(nodeId);
    } else {
      s.ready.add(nodeId);
    }
    this.beginSingleChirps(false);
    return true;
  }

  private beginSingleChirps(timedOut: boolean): void {
    const s = this.single;
    if (!s || s.started) return;
    const everyoneReady = [...s.participants].every((id) => s.ready.has(id));
    if (!everyoneReady && !timedOut) return;
    const listeners = [...s.ready].filter((id) => id !== s.targetId);
    if (!s.ready.has(s.targetId) || listeners.length < 2) {
      this.failSingle("Not enough devices answered to locate this one. Try again");
      return;
    }
    s.started = true;
    const plan = buildSingleDeviceSchedule(s.targetId, serverNowMs());
    for (const id of s.ready) {
      this.room.send(id, {
        v: PROTOCOL_VERSION,
        type: "calib.start",
        sessionId: s.sessionId,
        schedule: plan.schedule,
        chirpSpec: plan.chirpSpec,
        reps: plan.schedule.length,
      });
    }
    // Reports come in by themselves; this just tidies up the session afterwards.
    s.timers.push(setTimeout(() => this.endSingle(), plan.totalMs + SINGLE_REPORT_GRACE_MS));
  }

  private failSingle(message: string): void {
    const s = this.single;
    if (!s) return;
    this.room.send(s.requesterId, {
      v: PROTOCOL_VERSION,
      type: "error",
      code: "BAD_MESSAGE",
      message,
    } as AnyMessage);
    this.endSingle();
  }

  private endSingle(): void {
    const s = this.single;
    if (!s) return;
    for (const t of s.timers) clearTimeout(t);
    this.single = null;
    if (!s.placed && s.started) {
      this.room.send(s.requesterId, {
        v: PROTOCOL_VERSION,
        type: "error",
        code: "BAD_MESSAGE",
        message: "Could not locate that device. Check its microphone and try again",
      } as AnyMessage);
    }
    for (const id of s.participants) {
      this.room.send(id, { v: PROTOCOL_VERSION, type: "calib.done", sessionId: s.sessionId });
    }
  }

  /** Make sure the untransformed base has every placed speaker (also for hand-placed ones). */
  private seedCalibratedBase(): void {
    if (this.calibratedBase.length > 0) return;
    const src = this.durable.layoutBase?.length ? this.durable.layoutBase : this.durable.layoutNodes;
    this.calibratedBase = mergeManualOverrides(src.map(cloneLayoutNode), this.durable.manualOverrides);
  }

  /**
   * Where every placed speaker is right now, in the untransformed frame: the calibrated base with
   * the host's manual positions on top, including speakers that were only ever placed by hand.
   */
  private anchorSnapshot(): LayoutNode[] {
    const base = this.calibratedBase.map(cloneLayoutNode);
    const inBase = this.manualsInBaseFrame();
    for (const [nodeId, position] of Object.entries(inBase)) {
      if (!base.some((n) => n.nodeId === nodeId)) {
        base.push({ nodeId, position: { ...position }, uncertaintyM: 0, calibrated: false, manualOverride: true });
      }
    }
    return mergeManualOverrides(base, inBase);
  }

  /**
   * Manual positions are dragged on the displayed (flipped / rotated) map; bring them back to the
   * base frame so every position is in one coordinate system.
   */
  private manualsInBaseFrame(): Record<string, { x: number; y: number }> {
    const inBase: Record<string, { x: number; y: number }> = {};
    const entries = Object.entries(this.durable.manualOverrides);
    const asNodes: LayoutNode[] = entries.map(([nodeId, position]) => ({
      nodeId,
      position: { ...position },
      uncertaintyM: 0,
      calibrated: false,
      manualOverride: true,
    }));
    for (const n of invertLayoutTransform(asNodes, this.durable.layoutTransform)) inBase[n.nodeId] = n.position;
    return inBase;
  }

  /** Up to three connected speakers with a known position, well spread out and best placed. */
  private pickAnchors(targetId: string): string[] {
    const pool = this.anchorSnapshot().filter(
      (n) => n.nodeId !== targetId && this.room.get(n.nodeId) && !this.room.isVirtual(n.nodeId),
    );
    if (pool.length === 0) return [];
    const chosen = [pool.slice().sort((a, b) => a.uncertaintyM - b.uncertaintyM)[0]!];
    while (chosen.length < Math.min(3, pool.length)) {
      let best: LayoutNode | null = null;
      let bestSpread = -1;
      for (const c of pool) {
        if (chosen.includes(c)) continue;
        const spread = Math.min(
          ...chosen.map((o) => Math.hypot(c.position.x - o.position.x, c.position.y - o.position.y)),
        );
        if (spread > bestSpread) {
          bestSpread = spread;
          best = c;
        }
      }
      if (!best) break;
      chosen.push(best);
    }
    return chosen.map((n) => n.nodeId);
  }

  /** Reports during a quick calibration: place the one device, touch nothing else. */
  private ingestSingleReport(nodeId: string, measurements: CalibMeasurement[]): void {
    const s = this.single;
    if (!s) return;
    const prev = this.calibMeasurements.get(nodeId) ?? [];
    this.calibMeasurements.set(nodeId, [...prev, ...measurements].slice(-32));

    // The device's own output latency, from hearing itself, so it can be taken off the flight time.
    // A trim-only entry (no calibration session) is a placeholder, not a measured latency.
    const stored = this.durable.latencyByNode[s.targetId];
    let outputMs: number | undefined = stored && stored.sessionId !== "" ? stored.measuredOutputLatencyMs : undefined;
    const self = (this.calibMeasurements.get(s.targetId) ?? []).filter(
      (m) => m.emitterNodeId === s.targetId && m.confidence >= 0.5 && isFiniteNumber(m.tdoaMs),
    );
    if (self.length > 0) {
      outputMs = Math.max(0, Math.min(...self.map((m) => m.tdoaMs as number)));
      this.durable.latencyByNode[s.targetId] = {
        measuredOutputLatencyMs: outputMs,
        delayTrimMs: this.durable.latencyByNode[s.targetId]?.delayTrimMs ?? 0,
        sessionId: "calib-loopback",
        calibratedAtHostMs: serverNowMs(),
        skewWarning: false,
      };
      this.broadcastLatency();
    }

    // Without the device's own output delay the flight times are wrong by metres: wait for it.
    if (outputMs === undefined) return;
    const known = this.anchorSnapshot();
    const anchors: PlacementAnchor[] = [];
    for (const [receiverId, list] of this.calibMeasurements) {
      if (receiverId === s.targetId) continue;
      const base = known.find((n) => n.nodeId === receiverId);
      if (!base) continue;
      const heard = list.filter(
        (m) => m.emitterNodeId === s.targetId && isFiniteNumber(m.tdoaMs) && m.confidence >= 0.3,
      );
      if (heard.length === 0) continue;
      // The most confident readings, and their median, so one bad echo does not decide.
      const flights = heard
        .map((m) => delayMsToMeters(Math.max(0.1, (m.tdoaMs as number) - (outputMs as number))))
        .sort((a, b) => a - b);
      anchors.push({
        position: base.position,
        distanceM: flights[Math.floor(flights.length / 2)]!,
        weight: heard.reduce((a, m) => a + m.confidence, 0) / heard.length,
      });
    }
    if (anchors.length < 2) return;
    const others = known.filter((n) => n.nodeId !== s.targetId);
    const centre = {
      x: others.reduce((a, n) => a + n.position.x, 0) / Math.max(1, others.length),
      y: others.reduce((a, n) => a + n.position.y, 0) / Math.max(1, others.length),
    };
    const placed = placeDevice(anchors, centre);
    if (!placed) return;
    delete this.durable.manualOverrides[s.targetId];
    const entry: LayoutNode = {
      nodeId: s.targetId,
      position: placed.position,
      uncertaintyM: placed.uncertaintyM,
      calibrated: true,
    };
    const at = this.calibratedBase.findIndex((n) => n.nodeId === s.targetId);
    if (at >= 0) this.calibratedBase[at] = entry;
    else this.calibratedBase.push(entry);
    s.placed = true;
    this.publishLayout("mds");
  }

  ingestCalibReport(
    nodeId: string,
    sessionId: string,
    measurements: CalibMeasurement[],
  ): boolean {
    if (this.single?.sessionId === sessionId) {
      this.ingestSingleReport(nodeId, measurements);
      return true;
    }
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
    this.fullCalibStartedMs = 0;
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

    // The solver places dependent speakers from the manual ones, so it needs them in the base frame.
    const manualsBase = this.manualsInBaseFrame();
    const result = solveLayout({
      nodeIds,
      measurements: rebuilt,
      manualOverrides: manualsBase,
    });
    // Store untransformed base (manuals already merged by solver).
    this.calibratedBase = mergeManualOverrides(result.nodes, manualsBase);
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
    // Positions the host dragged are in the displayed frame: put them back in the base frame
    // before the transform is applied once more, and keep hand-placed speakers the base lacks.
    const inBase = this.manualsInBaseFrame();
    const withExtras = [...base];
    for (const [nodeId, position] of Object.entries(inBase)) {
      if (!withExtras.some((n) => n.nodeId === nodeId)) {
        withExtras.push({ nodeId, position: { ...position }, uncertaintyM: 0, calibrated: false, manualOverride: true });
      }
    }
    const withManuals = mergeManualOverrides(withExtras, inBase);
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
    // Hand-placed speakers move with the rest of the map: carry their displayed positions from the
    // old transform to the new one (through the base frame) before it is replaced.
    const base = this.manualsInBaseFrame();
    this.durable.layoutTransform = { rotationRad, flipX, flipY };
    const asNodes: LayoutNode[] = Object.entries(base).map(([nodeId, position]) => ({
      nodeId,
      position,
      uncertaintyM: 0,
      calibrated: false,
      manualOverride: true,
    }));
    for (const n of applyLayoutTransform(asNodes, this.durable.layoutTransform)) {
      this.durable.manualOverrides[n.nodeId] = { ...n.position };
    }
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

    if (this.durable.surround.enabled || this.surround.enableMix(now) > 0 || this.spotlight) {
      const frame = this.surround.tick(now, devices, this.currentEnergy(now));
      const sp = this.spotlight;
      const surroundOwnsMix = this.durable.surround.enabled || this.surround.enableMix(now) > 0;
      if (sp && !surroundOwnsMix) {
        // Surround is off, so nodes are playing at full gain: hand off from (and back to) that,
        // not from the 1/sqrt(n) resting mix.
        frame.mixes = frame.mixes.map((m) => ({ ...m, gain: 1 }));
      }
      // Every speaker that lost the spotlight eases out on its own, so quick successive swipes
      // never drop one abruptly.
      this.fadingSpotlights = this.fadingSpotlights.filter((fd) => now - fd.atMs < SPOTLIGHT_HANDOVER_MS);
      for (const fd of this.fadingSpotlights) {
        const k = 1 - (now - fd.atMs) / SPOTLIGHT_HANDOVER_MS;
        frame.mixes = applySpotlight(frame.mixes, fd.targetIds, fd.fromEnv * k, frame.floor);
      }
      if (sp) {
        const elapsed = now - sp.startedMs;
        frame.mixes = applySpotlight(frame.mixes, sp.targetIds, spotlightEnvelope(elapsed), frame.floor);
        // The frame that ends it is the first one back at the room's own mix.
        if (elapsed >= spotlightDurationMs()) {
          this.broadcastSpotlight(false);
          this.spotlight = null;
        }
      }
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
      active: this.room.hasNode(n.nodeId),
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
    // A swipe of the music itself hands the spotlight over instead of flinging a sound.
    if (soundId === PROGRAM_SOUND_ID) {
      this.startSpotlight(origin, velocity, targetNodeId);
      return;
    }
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

  /**
   * Hand the spotlight to a speaker: the one named, or the one the swipe points toward. The
   * emphasis moves there within a frame or two, holds, and eases back to the room's own mix.
   */
  private startSpotlight(
    origin: { x: number; y: number },
    velocity: { x: number; y: number },
    targetNodeId: string | undefined,
  ): void {
    const poses = this.devicePoses().filter((d) => d.active);
    const target =
      targetNodeId && poses.some((d) => d.nodeId === targetNodeId)
        ? targetNodeId
        : flickTargetDevice(origin, velocity, poses);
    if (!target) return;
    const now = serverNowMs();
    // A second swipe while one is running carries on from the emphasis already in place instead of
    // snapping back to the room's own mix: start it at the point on the ramp that matches.
    const current = this.spotlight ? spotlightEnvelope(now - this.spotlight.startedMs) : 0;
    const prev = this.spotlight;
    const sameTarget = prev !== null && prev.targetIds.length === 1 && prev.targetIds[0] === target;
    if (prev && !sameTarget && current > 0) {
      // A new speaker takes over: the old one eases out while the new one ramps in from zero.
      this.fadingSpotlights.push({ targetIds: prev.targetIds, fromEnv: current, atMs: now });
      this.spotlight = { targetIds: [target], startedMs: now };
    } else {
      const resumeAt = current > 0 ? rampPositionMs(current) : 0;
      this.spotlight = { targetIds: [target], startedMs: now - resumeAt };
    }
    this.broadcastSpotlight(true);
    this.ensureSpatialLoop();
    this.tickSpatial();
  }

  /** The running spotlight as a message, for someone who joins while it is on. */
  spotlightStateMessage() {
    const s = this.spotlight;
    if (!s || serverNowMs() - s.startedMs >= spotlightDurationMs()) return null;
    return {
      v: PROTOCOL_VERSION,
      type: "spotlight.state" as const,
      active: true,
      targetNodeIds: s.targetIds,
      startedHostMs: s.startedMs,
      ...SPOTLIGHT_TIMING,
    };
  }

  private broadcastSpotlight(active: boolean): void {
    const s = this.spotlight;
    this.room.broadcast({
      v: PROTOCOL_VERSION,
      type: "spotlight.state",
      active,
      targetNodeIds: s?.targetIds ?? [],
      startedHostMs: s?.startedMs ?? 0,
      ...SPOTLIGHT_TIMING,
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
