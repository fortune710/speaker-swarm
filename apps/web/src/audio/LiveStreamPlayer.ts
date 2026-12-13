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

  async start(delayMs: number): Promise<void> {
    await this.engine.unlock();
    this.delayMs = delayMs;
    if (!this.node) {
      const ctx = this.engine.ctx;
      await ctx.audioWorklet.addModule("/worklets/livePlayout.worklet.js");
      this.node = new AudioWorkletNode(ctx, "live-playout", { outputChannelCount: [2] });
      this.node.connect(this.engine.gain);
      this.node.port.onmessage = (ev: MessageEvent<{ t: string } & PlayerStats>) => {
        if (ev.data.t === "stats") this.onStats?.(ev.data);
      };
    }
    this.node.port.postMessage({ t: "reset" });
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
