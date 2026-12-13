import { Transport } from "@swarm/core/playback";

/** Host-time <-> local-time mapping (ClockService satisfies this). */
export interface ScheduleClock {
  hostToLocal(hostMs: number): number;
  localToHost(localMs: number): number;
}

export type TransportMessage =
  | { type: "transport.play"; assetId: string; hostTimeMs: number; positionMs: number }
  | { type: "transport.pause"; hostTimeMs: number; positionMs: number }
  | { type: "transport.seek"; hostTimeMs: number; positionMs: number }
  | {
      type: "transport.state";
      playing: boolean;
      assetId: string | null;
      positionMs: number;
      hostTimeMs: number;
    };

export type SchedulePlan =
  | { kind: "idle" }
  | { kind: "wait-asset"; assetId: string }
  /** The clock has too few samples to map host time: do not guess a position. */
  | { kind: "wait-clock"; assetId: string }
  | { kind: "failed"; assetId: string }
  | { kind: "ended"; assetId: string; positionMs: number }
  | {
      /** Seek to `positionMs`, then play at `startAtLocalMs` (this also covers a seek while playing). */
      kind: "start";
      assetId: string;
      startAtLocalMs: number;
      delayMs: number;
      positionMs: number;
    }
  | {
      /** Pause at `atLocalMs` and park at `positionMs`. */
      kind: "hold";
      assetId: string;
      atLocalMs: number;
      delayMs: number;
      positionMs: number;
    };

export interface ResolveInput {
  nowLocalMs: number;
  /** Output latency in ms (null/undefined = 0). */
  outputLatencyMs?: number | null;
  /** Track duration, used to detect the end of the media. */
  durationMs?: number | null;
  /** False while the clock has too few samples to map host time; playing then waits. */
  clockConfident?: boolean;
}

export interface ScheduleResolverOptions {
  clock: ScheduleClock;
  /** Commands scheduled further ahead than this are rejected as bogus. */
  maxLeadMs?: number;
}

const DEFAULT_MAX_LEAD_MS = 10_000;

/**
 * Turns host-time transport commands into local-time actions. It holds the
 * shared timeline (from `@swarm/core`) and re-derives the plan from it every
 * time `resolve` is called, so a late asset, a changed clock offset or a
 * delayed timer always lands on the position that is correct *now*.
 */
export class ScheduleResolver {
  private transport = new Transport();
  private ready = new Set<string>();
  private failed = new Set<string>();
  private readonly clock: ScheduleClock;
  private readonly maxLeadMs: number;

  constructor(options: ScheduleResolverOptions) {
    this.clock = options.clock;
    this.maxLeadMs = options.maxLeadMs ?? DEFAULT_MAX_LEAD_MS;
  }

  markAssetReady(assetId: string): void {
    this.failed.delete(assetId);
    this.ready.add(assetId);
  }

  markAssetFailed(assetId: string): void {
    this.ready.delete(assetId);
    this.failed.add(assetId);
  }

  clearAsset(assetId: string): void {
    this.ready.delete(assetId);
    this.failed.delete(assetId);
  }

  reset(): void {
    this.transport = new Transport();
    this.ready.clear();
    this.failed.clear();
  }

  /** Apply a transport message. Returns false when it was ignored. */
  apply(msg: TransportMessage, nowLocalMs: number): boolean {
    if (!Number.isFinite(msg.hostTimeMs) || !Number.isFinite(msg.positionMs)) return false;
    const positionMs = Math.max(0, msg.positionMs);
    const { hostTimeMs } = msg;
    const loaded = this.transport.getState().assetId !== null;

    switch (msg.type) {
      case "transport.play":
        if (this.tooFarAhead(hostTimeMs, nowLocalMs)) return false;
        this.transport.apply({ kind: "play", assetId: msg.assetId, hostTimeMs, positionMs });
        return true;
      case "transport.pause":
        if (!loaded || this.tooFarAhead(hostTimeMs, nowLocalMs)) return false;
        this.transport.apply({ kind: "pause", hostTimeMs, positionMs });
        return true;
      case "transport.seek":
        if (!loaded || this.tooFarAhead(hostTimeMs, nowLocalMs)) return false;
        this.transport.apply({ kind: "seek", hostTimeMs, positionMs });
        return true;
      case "transport.state": {
        if (msg.assetId === null) {
          if (msg.playing) return false;
          this.transport = new Transport();
          return true;
        }
        this.transport.apply({
          kind: "play",
          assetId: msg.assetId,
          hostTimeMs,
          positionMs,
        });
        if (!msg.playing) this.transport.apply({ kind: "pause", hostTimeMs, positionMs });
        return true;
      }
    }
  }

  resolve(input: ResolveInput): SchedulePlan {
    const state = this.transport.getState();
    const { assetId } = state;
    if (assetId === null) return { kind: "idle" };
    if (this.failed.has(assetId)) return { kind: "failed", assetId };
    if (!this.ready.has(assetId)) return { kind: "wait-asset", assetId };

    const { nowLocalMs } = input;
    const latency = input.outputLatencyMs ?? 0;
    const durationMs = input.durationMs && input.durationMs > 0 ? input.durationMs : null;
    const anchorLocal = this.clock.hostToLocal(state.anchorHostMs);

    const confident = input.clockConfident !== false;

    if (!state.playing) {
      // A paused position does not depend on the clock, so park at once when it is untrusted.
      const atLocalMs = confident ? anchorLocal : nowLocalMs;
      return this.capEnd(assetId, durationMs, state.positionMs, (positionMs) => ({
        kind: "hold",
        assetId,
        atLocalMs,
        delayMs: Math.max(0, atLocalMs - nowLocalMs),
        positionMs,
      }));
    }

    if (!confident) return { kind: "wait-clock", assetId };

    const scheduledAhead = anchorLocal - latency > nowLocalMs;
    if (scheduledAhead) {
      const startAtLocalMs = anchorLocal - latency;
      return this.capEnd(assetId, durationMs, state.positionMs, (positionMs) => ({
        kind: "start",
        assetId,
        startAtLocalMs,
        delayMs: startAtLocalMs - nowLocalMs,
        positionMs,
      }));
    }

    // Late: start now where the timeline will be when the sound is heard.
    const position = this.transport.positionAt(this.clock.localToHost(nowLocalMs + latency));
    return this.capEnd(assetId, durationMs, position, (positionMs) => ({
      kind: "start",
      assetId,
      startAtLocalMs: nowLocalMs,
      delayMs: 0,
      positionMs,
    }));
  }

  /** Where the timeline puts the media at a local time. */
  expectedPositionMs(localMs: number): number {
    return this.transport.positionAt(this.clock.localToHost(localMs));
  }

  private capEnd(
    assetId: string,
    durationMs: number | null,
    positionMs: number,
    build: (positionMs: number) => SchedulePlan,
  ): SchedulePlan {
    if (durationMs !== null && positionMs >= durationMs) {
      return { kind: "ended", assetId, positionMs: durationMs };
    }
    return build(positionMs);
  }

  private tooFarAhead(hostTimeMs: number, nowLocalMs: number): boolean {
    return this.clock.hostToLocal(hostTimeMs) - nowLocalMs > this.maxLeadMs;
  }
}
