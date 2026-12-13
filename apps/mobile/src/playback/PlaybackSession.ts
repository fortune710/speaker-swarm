import { AssetStore } from "./AssetStore";
import { DriftLoop, type DriftSample } from "./DriftLoop";
import type { Timers } from "./timers";
import { InterruptionDetector } from "./InterruptionDetector";
import type { PlayerPort } from "./PlayerPort";
import type { ScheduleResolver, SchedulePlan, TransportMessage } from "./ScheduleResolver";

export type PlaybackStatus = "idle" | "loading" | "ready" | "playing" | "interrupted" | "error";

export interface PlaybackState {
  status: PlaybackStatus;
  assetId: string | null;
  /** Most recent drift in ms (positive = ahead), refreshed about once a second. */
  skewMs: number | null;
  error?: string;
}

export type AssetLoadMessage = {
  type: "asset.load";
  assetId: string;
  url: string;
  bytes?: number;
};

export type SessionInput = AssetLoadMessage | TransportMessage;

export type SessionOutput =
  | { type: "asset.ready"; assetId: string; decodeMs: number; bytes: number }
  | { type: "asset.failed"; assetId: string; reason: string };

export interface PlaybackSessionOptions {
  assets: AssetStore;
  resolver: ScheduleResolver;
  /** Local clock in ms. */
  now: () => number;
  timers: Timers;
  send: (message: SessionOutput) => void;
  /** True once the clock has enough samples to schedule against. */
  isClockConfident: () => boolean;
  onChange?: (state: PlaybackState) => void;
  /** Now Playing / lock-screen text. Shown while this node is playing a room. */
  lockScreen?: { title: string; artist?: string };
  /** The OS audio service was reset: re-apply the app's audio session settings. */
  onAudioReset?: () => void;
}

const SKEW_REPORT_INTERVAL_MS = 1000;
/** A start that is this close to due is run now instead of rescheduled. */
const START_TOLERANCE_MS = 5;
/** A pre-seek within this distance of the final position is reused. */
const PRESEEK_TOLERANCE_MS = 5;

/**
 * Turns room messages into playback. Receives `asset.load` and `transport.*`,
 * keeps the schedule resolver current and executes whatever it resolves to:
 * pre-seek, start on time, hold, switch asset, with a drift loop correcting
 * while playing. Every async step is guarded by a generation counter so a
 * newer command always wins.
 */
export class PlaybackSession {
  private state: PlaybackState = { status: "idle", assetId: null, skewMs: null };
  private active: {
    player: PlayerPort;
    assetId: string;
    offError: () => void;
    detector: InterruptionDetector;
    lockScreenShown: boolean;
  } | null = null;
  private drift: DriftLoop | null = null;
  private cancelPending: (() => void) | null = null;
  private gen = 0;
  private disposed = false;
  private lastSkewEmit = Number.NEGATIVE_INFINITY;
  private preSeek: { player: PlayerPort; positionMs: number } | null = null;

  constructor(private readonly opts: PlaybackSessionOptions) {}

  getState(): PlaybackState {
    return this.state;
  }

  handleMessage(msg: SessionInput): void {
    if (this.disposed) return;
    if (msg.type === "asset.load") {
      void this.loadAsset(msg);
      return;
    }
    if (this.opts.resolver.apply(msg, this.opts.now())) this.reconcile();
  }

  /** Re-derive playback from the timeline (after an interruption, clock change or foregrounding). */
  resync(): void {
    this.reconcile();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.gen++;
    this.cancelPendingTimer();
    this.drift?.stop();
    this.drift = null;
    this.releaseActive(false);
    this.opts.assets.disposeAll();
    this.state = { status: "idle", assetId: null, skewMs: null };
    this.opts.onChange?.(this.state);
  }

  // --- assets -------------------------------------------------------------

  private async loadAsset(msg: AssetLoadMessage): Promise<void> {
    const { assets, resolver, send } = this.opts;
    if (this.state.status === "idle") this.setState({ status: "loading", assetId: msg.assetId });
    const result = await assets.load(msg.assetId, msg.url, { bytes: msg.bytes });
    if (this.disposed) return;

    if (!result.ok) {
      resolver.markAssetFailed(msg.assetId);
      send({ type: "asset.failed", assetId: msg.assetId, reason: result.reason });
      if (this.state.status !== "playing") {
        this.setState({ status: "error", assetId: msg.assetId, error: result.reason });
      }
      return;
    }

    const probe = resolver.resolve({
      nowLocalMs: this.opts.now(),
      clockConfident: this.opts.isClockConfident(),
    });
    const waiting = probe.kind === "wait-asset" && probe.assetId === msg.assetId;
    resolver.markAssetReady(msg.assetId);
    send({
      type: "asset.ready",
      assetId: msg.assetId,
      decodeMs: result.decodeMs,
      bytes: result.bytes,
    });
    if (waiting) this.reconcile();
    else if (this.state.status === "idle" || this.state.status === "loading") {
      this.setState({ status: "ready", assetId: msg.assetId });
    }
  }

  // --- planning -----------------------------------------------------------

  private plan(): { plan: SchedulePlan; player: PlayerPort | undefined } {
    const { resolver, now, isClockConfident, assets } = this.opts;
    const base = { nowLocalMs: now(), clockConfident: isClockConfident() };
    const probe = resolver.resolve(base);
    const player = "assetId" in probe ? assets.get(probe.assetId) : undefined;
    if (!player) return { plan: probe, player };
    const plan = resolver.resolve({
      ...base,
      outputLatencyMs: player.getOutputLatencyMs(),
      durationMs: player.getStatus()?.durationMs ?? null,
    });
    return { plan, player };
  }

  private reconcile(): void {
    if (this.disposed) return;
    this.cancelPendingTimer();
    const gen = ++this.gen;
    const { plan, player } = this.plan();

    switch (plan.kind) {
      case "idle":
        this.stopPlayback();
        this.setState({ status: "idle", assetId: null, skewMs: null });
        return;
      case "wait-asset":
      case "wait-clock":
        this.stopPlayback();
        this.setState({ status: "loading", assetId: plan.assetId, skewMs: null });
        return;
      case "failed":
        this.stopPlayback();
        this.setState({ status: "error", assetId: plan.assetId, skewMs: null });
        return;
      case "ended":
      case "hold":
      case "start":
        if (!player) {
          // The asset was evicted: load it again before playing.
          this.opts.resolver.clearAsset(plan.assetId);
          this.stopPlayback();
          this.setState({ status: "loading", assetId: plan.assetId, skewMs: null });
          return;
        }
        break;
    }

    if (plan.kind === "ended") {
      this.activate(player!, plan.assetId);
      this.stopPlayback(false);
      this.setState({ status: "ready", assetId: plan.assetId, skewMs: null });
    } else if (plan.kind === "hold") {
      this.activate(player!, plan.assetId);
      this.runAt(plan.delayMs, gen, () => this.runHold(plan.assetId, plan.positionMs, player!));
    } else if (plan.kind === "start") {
      this.runStart(plan, player!, gen);
    }
  }

  // --- execution ----------------------------------------------------------

  private runAt(delayMs: number, gen: number, fn: () => void): void {
    if (delayMs <= 0) {
      fn();
      return;
    }
    this.cancelPending = this.opts.timers.once(() => {
      this.cancelPending = null;
      if (gen === this.gen && !this.disposed) fn();
    }, delayMs);
  }

  private runHold(assetId: string, positionMs: number, player: PlayerPort): void {
    this.drift?.stop();
    this.preSeek = null;
    player.pause();
    void player.seekToMs(positionMs);
    this.setState({ status: "ready", assetId, skewMs: null });
  }

  private runStart(
    plan: Extract<SchedulePlan, { kind: "start" }>,
    player: PlayerPort,
    gen: number,
  ): void {
    this.activate(player, plan.assetId);
    if (plan.delayMs <= 0) {
      this.startNow(plan, player, gen);
      return;
    }
    // Not due yet: stop correcting against a timeline that has not started, and get ready.
    this.drift?.stop();
    if (!player.isPlayIntended) {
      this.preSeek = { player, positionMs: plan.positionMs };
      player.pause();
      void player.seekToMs(plan.positionMs);
      this.setState({ status: "ready", assetId: plan.assetId, skewMs: null });
    } else {
      this.preSeek = null;
    }
    this.scheduleFire(plan.delayMs, gen);
  }

  private scheduleFire(delayMs: number, gen: number): void {
    this.runAt(delayMs, gen, () => {
      const { plan, player } = this.plan();
      if (plan.kind !== "start" || !player) {
        this.reconcile();
        return;
      }
      if (plan.delayMs > START_TOLERANCE_MS) {
        this.scheduleFire(plan.delayMs, gen); // the clock moved: wait the remainder
        return;
      }
      this.startNow(plan, player, gen);
    });
  }

  private startNow(
    plan: Extract<SchedulePlan, { kind: "start" }>,
    player: PlayerPort,
    gen: number,
  ): void {
    const pre = this.preSeek;
    this.preSeek = null;
    const seeked =
      pre !== null &&
      pre.player === player &&
      Math.abs(pre.positionMs - plan.positionMs) <= PRESEEK_TOLERANCE_MS;

    const begin = () => {
      player.play();
      this.showLockScreen();
      this.startDrift(player);
      if (!seeked) this.drift?.markSeek();
      this.setState({ status: "playing", assetId: plan.assetId, error: undefined });
    };
    if (seeked) {
      begin();
      return;
    }
    void player.seekToMs(plan.positionMs).then(() => {
      if (gen === this.gen && !this.disposed) begin();
    });
  }

  private startDrift(player: PlayerPort): void {
    this.drift?.stop();
    this.drift = new DriftLoop({
      player,
      now: this.opts.now,
      expectedPositionMs: (t) => this.opts.resolver.expectedPositionMs(t),
      onSample: (s) => this.onSample(s),
      schedule: (fn, ms) => this.opts.timers.every(fn, ms),
    });
    this.drift.start();
  }

  private onSample(sample: DriftSample): void {
    const now = this.opts.now();
    if (now - this.lastSkewEmit < SKEW_REPORT_INTERVAL_MS) return;
    this.lastSkewEmit = now;
    this.setState({ skewMs: Math.round(sample.errorMs * 10) / 10 });
  }

  private activate(player: PlayerPort, assetId: string): void {
    if (this.active?.player === player) return;
    this.drift?.stop();
    this.releaseActive(true);
    this.preSeek = null;
    this.opts.assets.setActive(assetId);
    this.active = {
      player,
      assetId,
      offError: player.onError((e) =>
        this.setState({ status: "error", error: e.message, skewMs: null }),
      ),
      detector: new InterruptionDetector({
        player,
        timers: this.opts.timers,
        onInterrupted: () => this.setState({ status: "interrupted", skewMs: null }),
        // The OS restarts audio where it paused, so re-align with the timeline either way.
        onResumed: () => this.reconcile(),
        onReset: () => {
          this.opts.onAudioReset?.();
          this.reconcile();
        },
      }),
      lockScreenShown: false,
    };
  }

  private stopPlayback(deactivate = true): void {
    this.drift?.stop();
    this.drift = null;
    this.preSeek = null;
    this.active?.player.pause();
    if (deactivate && this.active) {
      this.releaseActive(false);
      this.opts.assets.setActive(null);
    }
  }

  private showLockScreen(): void {
    const { active } = this;
    const { lockScreen } = this.opts;
    if (!active || active.lockScreenShown || !lockScreen) return;
    active.lockScreenShown = true;
    // Live stream: the room is the timeline, so no scrubber. Lock-screen pause only mutes this node.
    active.player.setLockScreen({ ...lockScreen, isLiveStream: true });
  }

  private releaseActive(pause: boolean): void {
    if (!this.active) return;
    if (this.active.lockScreenShown) this.active.player.setLockScreen(null);
    this.active.offError();
    this.active.detector.dispose();
    if (pause) this.active.player.pause();
    this.active = null;
  }

  private cancelPendingTimer(): void {
    this.cancelPending?.();
    this.cancelPending = null;
  }

  private setState(patch: Partial<PlaybackState>): void {
    const next = { ...this.state, ...patch };
    if (
      next.status === this.state.status &&
      next.assetId === this.state.assetId &&
      next.skewMs === this.state.skewMs &&
      next.error === this.state.error
    ) {
      return;
    }
    this.state = next;
    this.opts.onChange?.(next);
  }
}
