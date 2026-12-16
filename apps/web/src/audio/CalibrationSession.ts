import { renderChirp, type ChirpSpec } from "@swarm/core";
import { AudioEngine } from "./AudioEngine";
import { MicCapture } from "./MicCapture";
import type { SignalingClient } from "../signaling/SignalingClient";
import { msUntilHost, splitCalibrationSlots } from "../lib/endpointCalibration";
import { getOwnedEndpoints } from "../lib/ownedEndpoints";
import { playEndpointChirp } from "../lib/tauriBridge";

/** How this window plays a chirp through a speaker it owns (the desktop app only). */
export interface NativeEmitter {
  owned(): readonly string[];
  play(endpointId: string, delayMs: number, spec: ChirpSpec): Promise<void>;
}

const defaultNative: NativeEmitter = {
  owned: getOwnedEndpoints,
  play: (id, delayMs, spec) => playEndpointChirp(id, delayMs, spec),
};

export type CalibUiState = {
  active: boolean;
  micOn: boolean;
  sessionId: string | null;
};

type Listener = (s: CalibUiState) => void;

/** How long before a native chirp plays it is handed to the desktop engine (it cannot be recalled after). */
const NATIVE_HANDOVER_MS = 200;

/**
 * Client-side calibration orchestrator: mic capture + chirp emit + worklet detect.
 */
export class CalibrationSession {
  private mic = new MicCapture();
  private state: CalibUiState = { active: false, micOn: false, sessionId: null };
  private listeners = new Set<Listener>();
  private workletNode: AudioWorkletNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  /** Scheduled chirps and the report timer of the running session; cleanup() cancels them. */
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly client: SignalingClient,
    private readonly getNodeId: () => string | undefined,
    private readonly engine: AudioEngine = AudioEngine.get(),
    private readonly native: NativeEmitter = defaultNative,
    /** Maps a host-clock time to this device's clock (set after clock sync). */
    private readonly hostToLocal: (hostMs: number) => number = (h) => h,
  ) {}

  private msUntil(hostMs: number): number {
    return msUntilHost(hostMs, performance.now() + performance.timeOrigin, this.hostToLocal);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private setState(partial: Partial<CalibUiState>): void {
    this.state = { ...this.state, ...partial };
    for (const l of this.listeners) l(this.state);
  }

  async onPrepare(sessionId: string): Promise<void> {
    this.setState({ active: true, sessionId, micOn: false });
    try {
      const result = await this.mic.start();
      this.setState({ micOn: true });
      await this.ensureWorklet(sessionId);
      this.client.send({
        type: "calib.ready",
        sessionId,
        mic: "ok",
        constraintsHonored: result.constraintsHonored,
      });
    } catch (err) {
      // Cancelled while the permission prompt was open: say nothing about a session that is over.
      if (!this.state.active || this.state.sessionId !== sessionId) return;
      const denied =
        err instanceof DOMException &&
        (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
      this.client.send({
        type: "calib.ready",
        sessionId,
        mic: denied ? "denied" : "error",
        constraintsHonored: false,
      });
      this.cleanup();
    }
  }

  async onStart(msg: {
    sessionId: string;
    schedule: Array<{ nodeId: string; hostTimeMs: number; rep: number }>;
    chirpSpec: ChirpSpec;
    reps: number;
  }): Promise<void> {
    const nodeId = this.getNodeId();
    if (!nodeId) return;
    await this.ensureWorklet(msg.sessionId);
    if (this.state.sessionId !== msg.sessionId) return;

    const { web: mySlots, native: nativeSlots } = splitCalibrationSlots(
      msg.schedule,
      nodeId,
      this.native.owned(),
    );
    // Speakers this app drives natively cannot play a browser chirp: the desktop app plays it.
    for (const slot of nativeSlots) {
      const delayMs = this.msUntil(slot.hostTimeMs);
      // The desktop engine cannot cancel a chirp it has queued, so hand it over only shortly
      // before it plays; until then a cancel (cleanup) can still stop it.
      const lead = Math.max(0, delayMs - NATIVE_HANDOVER_MS);
      const t = setTimeout(() => {
        this.timers.delete(t);
        if (this.state.sessionId !== msg.sessionId) return;
        void this.native.play(slot.endpointId, Math.max(0, this.msUntil(slot.hostTimeMs)), msg.chirpSpec).catch(() => {
          // The speaker may have just disconnected; it will simply report no measurement.
        });
      }, lead);
      this.timers.add(t);
    }
    // Schedule chirp emits for our slots
    for (const slot of mySlots) {
      const delay = this.msUntil(slot.hostTimeMs);
      const t = setTimeout(() => {
        this.timers.delete(t);
        // A chirp from a session that was cancelled or replaced must never play into a newer one.
        if (this.state.sessionId !== msg.sessionId) return;
        void this.emitChirp(msg.chirpSpec);
      }, delay);
      this.timers.add(t);
    }

    // Configure detector slots (frame estimates from host times — approximate)
    const sr = this.engine.ctx.sampleRate;
    const nowCtx = this.engine.ctx.currentTime;
    const slots = msg.schedule.map((s) => {
      const relSec = this.msUntil(s.hostTimeMs) / 1000;
      const startFrame = Math.round((nowCtx + relSec) * sr);
      const endFrame = startFrame + Math.round(0.45 * sr);
      return {
        startFrame,
        endFrame,
        emitterNodeId: s.nodeId,
        rep: s.rep,
        emitTimeSec: relSec + nowCtx,
      };
    });
    this.workletNode?.port.postMessage({ type: "configure", chirpSpec: msg.chirpSpec });
    this.workletNode?.port.postMessage({ type: "slots", slots });

    const measurements: Array<{
      emitterNodeId: string;
      rep: number;
      toaHostMs: number;
      tdoaMs?: number;
      confidence: number;
      peakSample?: number;
      levelDb?: number;
    }> = [];

    const onMsg = (ev: MessageEvent) => {
      const data = ev.data as {
        type: string;
        emitterNodeId: string;
        rep: number;
        toaHostMs?: number;
        tdoaMs?: number;
        confidence: number;
        peakSample?: number;
        levelDb?: number;
        rejected?: boolean;
      };
      if (data.type !== "measurement" || data.rejected) return;
      measurements.push({
        emitterNodeId: data.emitterNodeId,
        rep: data.rep,
        toaHostMs: data.toaHostMs ?? 0,
        tdoaMs: data.tdoaMs,
        confidence: data.confidence,
        peakSample: data.peakSample,
        levelDb: data.levelDb,
      });
    };
    this.workletNode?.port.addEventListener("message", onMsg);

    const last = msg.schedule[msg.schedule.length - 1];
    const doneAt = last
      ? this.msUntil(last.hostTimeMs) + 600
      : 8000;
    const doneTimer = setTimeout(() => {
      this.timers.delete(doneTimer);
      // This run was cancelled or replaced (e.g. a quick calibration began): do not report for it
      // or clean up the session that now owns the microphone.
      if (this.state.sessionId !== msg.sessionId) return;
      this.workletNode?.port.removeEventListener("message", onMsg);
      this.client.send({
        type: "calib.report",
        sessionId: msg.sessionId,
        measurements,
      });
      this.cleanup();
    }, doneAt);
    this.timers.add(doneTimer);
  }

  /** A cancel or done for another session (e.g. an older full run) must not end this one. */
  private isStale(sessionId?: string): boolean {
    return sessionId !== undefined && this.state.sessionId !== undefined && this.state.sessionId !== sessionId;
  }

  onCancel(sessionId?: string): void {
    if (this.isStale(sessionId)) return;
    this.cleanup();
  }

  onDone(sessionId?: string): void {
    if (this.isStale(sessionId)) return;
    this.cleanup();
  }

  private async ensureWorklet(sessionId: string): Promise<void> {
    if (this.workletNode) return;
    await this.engine.ctx.audioWorklet.addModule("/worklets/chirpDetector.worklet.js");
    // The session ended (cancelled or replaced) while the module loaded: leave no stale worklet.
    if (this.state.sessionId !== sessionId || this.workletNode) return;
    this.workletNode = new AudioWorkletNode(this.engine.ctx, "chirp-detector");
    const stream = this.mic.getStream();
    if (stream) {
      this.sourceNode = this.engine.ctx.createMediaStreamSource(stream);
      this.sourceNode.connect(this.workletNode);
    }
  }

  private async emitChirp(spec: ChirpSpec): Promise<void> {
    const pcm = renderChirp(spec, this.engine.ctx.sampleRate);
    const buf = this.engine.ctx.createBuffer(1, pcm.length, this.engine.ctx.sampleRate);
    buf.copyToChannel(new Float32Array(pcm), 0);
    const src = this.engine.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.engine.calibrationOut);
    src.start();
  }

  private cleanup(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.workletNode?.port.postMessage({ type: "stop" });
    try {
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.workletNode?.disconnect();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    this.workletNode = null;
    this.mic.stop();
    this.setState({ active: false, micOn: false, sessionId: null });
  }
}
