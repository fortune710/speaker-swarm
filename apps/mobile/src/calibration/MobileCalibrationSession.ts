import type { ChirpSpec } from "@swarm/core";

import type { Timers } from "../playback/timers";
import { ChirpDetector } from "./ChirpDetector";
import type { ChirpMeasurement, MicPort } from "./types";

export interface CalibrationClient {
  send(message: unknown): void;
}

export interface CalibUiState {
  active: boolean;
  micOn: boolean;
  sessionId: string | null;
}

export interface MobileCalibrationOptions {
  client: CalibrationClient;
  getNodeId: () => string | undefined;
  mic: MicPort;
  timers: Timers;
  /** Current time on the host clock (the synced clock, not the device clock). */
  nowHostMs: () => number;
  /** Play the calibration chirp through this device's speaker now. */
  emitChirp: (spec: ChirpSpec) => Promise<void>;
  sampleRate: number;
}

interface StartMessage {
  sessionId: string;
  schedule: { nodeId: string; hostTimeMs: number; rep: number }[];
  chirpSpec: ChirpSpec;
  reps: number;
}

/** After the last slot, wait this long for the final arrival before reporting. */
const REPORT_GUARD_MS = 600;

function isDenied(err: unknown): boolean {
  const e = err as { code?: unknown; name?: unknown } | null;
  return (
    e?.code === "denied" ||
    e?.code === "ERR_MIC_DENIED" ||
    e?.name === "NotAllowedError" ||
    e?.name === "PermissionDeniedError"
  );
}

/**
 * Mobile counterpart of the web `CalibrationSession`: same `calib.*` protocol, but the mic is the
 * native raw capture and detection runs in TS. The mic is on only between prepare and
 * report/cancel/done/background, and only scalar measurements are sent.
 */
export class MobileCalibrationSession {
  private state: CalibUiState = { active: false, micOn: false, sessionId: null };
  private listeners = new Set<(s: CalibUiState) => void>();
  private cancels: (() => void)[] = [];
  private offChunk: (() => void) | null = null;
  private detector: ChirpDetector | null = null;
  private measurements: ChirpMeasurement[] = [];

  constructor(private readonly o: MobileCalibrationOptions) {}

  subscribe(fn: (s: CalibUiState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  async onPrepare(sessionId: string): Promise<void> {
    this.setState({ active: true, sessionId, micOn: false });
    try {
      const result = await this.o.mic.start();
      if (this.state.sessionId !== sessionId) {
        // Cancelled while the permission prompt or the engine start was pending.
        this.o.mic.stop();
        return;
      }
      this.offChunk = this.o.mic.onChunk((samples, hostMs) => {
        if (!this.detector) return;
        this.measurements.push(...this.detector.push(samples, hostMs));
      });
      this.setState({ micOn: true });
      this.o.client.send({
        type: "calib.ready",
        sessionId,
        mic: "ok",
        constraintsHonored: result.constraintsHonored,
      });
    } catch (err) {
      if (this.state.sessionId !== sessionId) return;
      this.o.client.send({
        type: "calib.ready",
        sessionId,
        mic: isDenied(err) ? "denied" : "error",
        constraintsHonored: false,
      });
      this.cleanup();
    }
  }

  async onStart(msg: StartMessage): Promise<void> {
    const nodeId = this.o.getNodeId();
    if (!nodeId || this.state.sessionId !== msg.sessionId) return;

    this.measurements = [];
    this.detector = new ChirpDetector({
      sampleRate: this.o.sampleRate,
      chirpSpec: msg.chirpSpec,
      slots: msg.schedule.map((s) => ({ emitterNodeId: s.nodeId, rep: s.rep, hostTimeMs: s.hostTimeMs })),
    });

    for (const slot of msg.schedule.filter((s) => s.nodeId === nodeId)) {
      const wait = Math.max(0, slot.hostTimeMs - this.o.nowHostMs());
      this.cancels.push(
        this.o.timers.once(() => {
          // A chirp from a cancelled or replaced session must never play into a newer one.
          if (this.state.sessionId !== msg.sessionId) return;
          void this.o.emitChirp(msg.chirpSpec).catch(() => {
            // The speaker may have just disconnected; it reports no measurement.
          });
        }, wait),
      );
    }

    const last = msg.schedule[msg.schedule.length - 1];
    const reportIn = last ? Math.max(0, last.hostTimeMs - this.o.nowHostMs()) + REPORT_GUARD_MS : 8000;
    this.cancels.push(
      this.o.timers.once(() => {
        if (this.state.sessionId !== msg.sessionId) return;
        const rest = this.detector?.flush() ?? [];
        this.o.client.send({
          type: "calib.report",
          sessionId: msg.sessionId,
          measurements: [...this.measurements, ...rest],
        });
        this.cleanup();
      }, reportIn),
    );
  }

  onCancel(sessionId?: string): void {
    if (this.isStale(sessionId)) return;
    this.cleanup();
  }

  onDone(sessionId?: string): void {
    if (this.isStale(sessionId)) return;
    this.cleanup();
  }

  /** The app left the foreground: the mic must not keep running. */
  onBackground(): void {
    this.cleanup();
  }

  private isStale(sessionId?: string): boolean {
    return sessionId !== undefined && this.state.sessionId !== null && this.state.sessionId !== sessionId;
  }

  private setState(partial: Partial<CalibUiState>): void {
    this.state = { ...this.state, ...partial };
    for (const l of this.listeners) l(this.state);
  }

  private cleanup(): void {
    for (const c of this.cancels) c();
    this.cancels = [];
    this.offChunk?.();
    this.offChunk = null;
    this.detector = null;
    this.measurements = [];
    this.o.mic.stop();
    this.setState({ active: false, micOn: false, sessionId: null });
  }
}
