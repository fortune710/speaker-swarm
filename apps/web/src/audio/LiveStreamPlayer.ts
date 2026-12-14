import { DEFAULT_PLAYOUT_DELAY_MS } from "@swarm/core/stream";
import { AudioEngine } from "./AudioEngine";

export interface PlayerStats {
  state: string;
  recommendedDelayMs: number;
  stats: Record<string, number>;
}

/**
 * Node-side live playback: frames arrive from the relay, the worklet's jitter
 * buffer plays each at captureHostMs + playoutDelay on the shared timeline.
 * Web nodes need no install; this only needs AudioWorklet.
 */
export class LiveStreamPlayer {
  private node: AudioWorkletNode | null = null;
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private hostOffsetMs = 0;
  private delayMs = DEFAULT_PLAYOUT_DELAY_MS;
  onStats: ((s: PlayerStats) => void) | null = null;

  constructor(private readonly engine: AudioEngine = AudioEngine.get()) {}

  /** Host time = performance.now() + offset (same convention as PlaybackEngine). */
  setHostOffsetMs(ms: number): void {
    this.hostOffsetMs = ms;
    this.postClock();
  }

  /** Bumped by stop()/dispose() so an in-flight start() can tell it has been cancelled. */
  private generation = 0;
  private starting: Promise<void> | null = null;

  async start(delayMs: number): Promise<void> {
    this.delayMs = delayMs;
    // Captured now: work queued behind a slower start must still be cancelled by a stop()
    // that happens while it waits, yet a start requested after stop() gets the new value.
    const gen = this.generation;
    // Serialize: an overlapping start waits for the one in flight, then reuses its node.
    const prev = this.starting;
    const run = (async () => {
      await prev?.catch(() => {});
      await this.startInner(gen);
    })();
    this.starting = run;
    try {
      await run;
    } finally {
      if (this.starting === run) this.starting = null;
    }
  }

  private async startInner(gen: number): Promise<void> {
    if (gen !== this.generation) return;
    await this.engine.unlock();
    if (gen !== this.generation) return;
    if (!this.node) {
      const ctx = this.engine.ctx;
      await ctx.audioWorklet.addModule("/worklets/livePlayout.worklet.js");
      // stop()/dispose() ran while the module loaded: create nothing.
      if (gen !== this.generation) return;
      const node = new AudioWorkletNode(ctx, "live-playout", { outputChannelCount: [2] });
      node.connect(this.engine.gain);
      node.port.onmessage = (ev: MessageEvent<{ t: string } & PlayerStats>) => {
        if (ev.data.t === "stats") this.onStats?.(ev.data);
      };
      this.node = node;
    }
    this.node.port.postMessage({ t: "reset" });
    // Read at post time: a setDelay() during unlock()/addModule() must win.
    this.node.port.postMessage({ t: "delay", ms: this.delayMs });
    this.postClock();
    // Re-sync the context→host mapping so slow drift between the clocks is tracked.
    this.clockTimer ??= setInterval(() => this.postClock(), 1000);
  }

  setDelay(ms: number): void {
    this.delayMs = ms;
    this.node?.port.postMessage({ t: "delay", ms });
  }

  pushFrame(bytes: ArrayBuffer): void {
    this.node?.port.postMessage(
      { t: "frame", bytes, arrivalHostMs: performance.now() + this.hostOffsetMs },
      [bytes],
    );
  }

  stop(): void {
    this.generation++;
    if (this.clockTimer) clearInterval(this.clockTimer);
    this.clockTimer = null;
    this.node?.port.postMessage({ t: "reset" });
  }

  dispose(): void {
    this.stop();
    this.node?.disconnect();
    this.node = null;
  }

  private postClock(): void {
    if (!this.node) return;
    const ctx = this.engine.ctx;
    const ts = ctx.getOutputTimestamp?.();
    const perf = ts?.performanceTime ?? performance.now();
    const ctxTime = ts?.contextTime ?? ctx.currentTime;
    this.node.port.postMessage({
      t: "clock",
      hostMsMinusContextMs: perf + this.hostOffsetMs - ctxTime * 1000,
    });
    const out = ((ctx as AudioContext).outputLatency ?? 0) + (ctx.baseLatency ?? 0);
    this.node.port.postMessage({ t: "output-offset", ms: ts ? 0 : out * 1000 });
  }
}
