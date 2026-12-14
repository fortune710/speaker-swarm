import { encodePcm16Payload } from "@swarm/core/stream";
import { LiveStreamHost } from "./LiveStreamHost";
import { NativeCapture, getTauri, type CapturePrompt, type CaptureState } from "./NativeCapture";
import {
  TabAudioCapture,
  detectTabCaptureSupport,
  type TabCaptureResult,
  type TabCaptureSupport,
} from "./TabAudioCapture";
import type { SignalingClient } from "../signaling/SignalingClient";

export interface LiveHostState {
  live: boolean;
  source: "browser-tab" | "system-audio" | null;
  /** Desktop app with a working capture backend. */
  nativeAvailable?: boolean;
  captureState?: CaptureState;
  prompt?: CapturePrompt | null;
  playoutDelayMs: number;
  /** 0..1 peak level for the meter. */
  level: number;
  warning?: string;
  error?: string;
}

/** Browser-hosted live source: tab audio → 48 kHz tap → frames → relay. */
export class LiveHostSession {
  private ctx: AudioContext | null = null;
  private tap: AudioWorkletNode | null = null;
  private srcNode: MediaStreamAudioSourceNode | null = null;
  private capture: TabAudioCapture;
  private readonly host: LiveStreamHost;
  private state: LiveHostState = { live: false, source: null, playoutDelayMs: 250, level: 0 };
  private readonly listeners = new Set<(s: LiveHostState) => void>();
  /** context-time→host-time offset, refreshed per chunk. */
  hostNowMs: () => number = () => performance.now();
  private unsubs: Array<() => void> = [];
  private native: NativeCapture | null = null;

  constructor(private readonly client: SignalingClient) {
    this.host = new LiveStreamHost({
      transport: {
        sendJson: (m) => client.send(m as never),
        sendBinary: (d) => void client.sendBinary(d),
      },
      encoder: { encode: encodePcm16Payload },
    });
    this.capture = new TabAudioCapture({
      mediaDevices: navigator.mediaDevices as never,
      env: this.env(),
      onEnded: (reason) => {
        this.host.end(reason);
        this.teardownAudio();
        this.set({ live: false, source: null, level: 0 });
      },
    });
    const tauri = getTauri(window as unknown as { __TAURI__?: unknown });
    if (tauri) {
      this.native = new NativeCapture(tauri, () => this.hostNowMs());
      void this.native.supported().then((ok) => this.set({ nativeAvailable: ok }));
    }
    this.unsubs.push(
      client.onMessage((m) => {
        if (m.type === "stream.stats" && this.host.onNodeStats(m.recommendedDelayMs, m.streamId)) {
          this.set({ playoutDelayMs: this.host.playoutDelayMs });
        }
      }),
    );
  }

  private env() {
    return {
      userAgent: navigator.userAgent,
      isSecureContext: window.isSecureContext,
      hasGetDisplayMedia: typeof navigator.mediaDevices?.getDisplayMedia === "function",
    };
  }

  support(): TabCaptureSupport {
    return detectTabCaptureSupport(this.env());
  }

  subscribe(fn: (s: LiveHostState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private set(p: Partial<LiveHostState>): void {
    this.state = { ...this.state, ...p };
    for (const l of this.listeners) l(this.state);
  }

  async startTab(): Promise<void> {
    this.set({ error: undefined, warning: undefined });
    let res: TabCaptureResult;
    try {
      res = await this.capture.start();
    } catch (e) {
      this.set({ error: (e as Error).message });
      return;
    }
    // A dedicated 48 kHz context: the browser resamples for us, so frames are always 48 kHz.
    const ctx = new AudioContext({ sampleRate: 48_000 });
    await ctx.audioWorklet.addModule("/worklets/captureTap.worklet.js");
    const tap = new AudioWorkletNode(ctx, "capture-tap", { numberOfOutputs: 0, channelCount: 2 });
    const src = ctx.createMediaStreamSource(res.stream);
    src.connect(tap);
    this.ctx = ctx;
    this.tap = tap;
    this.srcNode = src;
    this.host.begin("browser-tab", this.state.playoutDelayMs);
    tap.port.onmessage = (ev: MessageEvent<{ samples: Float32Array; contextTime: number }>) => {
      // context time → host time: this tab's clock + (host offset applied by the room session)
      const hostMs = this.hostNowMs() - (ctx.currentTime - ev.data.contextTime) * 1000;
      this.host.pushSamples(ev.data.samples, hostMs);
      let peak = 0;
      for (const v of ev.data.samples) peak = Math.max(peak, Math.abs(v));
      this.set({ level: Math.max(peak, this.state.level * 0.9) });
    };
    this.set({ live: true, source: "browser-tab", warning: res.warning });
  }

  /** Desktop only: capture the system's audio output natively. */
  async startNative(): Promise<void> {
    if (!this.native) return;
    this.set({ error: undefined, warning: undefined, prompt: null });
    this.host.begin("system-audio", this.state.playoutDelayMs, "opus");
    try {
      await this.native.start({
        onFrame: (b) => this.host.relayFrame(b),
        onLevel: (l) => {
          const lin = Number.isFinite(l.peakDb) ? 10 ** (l.peakDb / 20) : 0;
          this.set({ level: Math.min(1, lin) });
        },
        onState: (captureState) => this.set({ captureState }),
        onPrompt: (prompt) => this.set({ prompt }),
        onWarning: (warning) => this.set({ warning }),
      });
      this.set({ live: true, source: "system-audio" });
    } catch (e) {
      this.host.end("error");
      this.set({ error: (e as Error).message, live: false, source: null });
    }
  }

  stop(): void {
    if (this.state.source === "system-audio") {
      void this.native?.stop();
      this.host.end("host-stopped");
      this.set({ live: false, source: null, level: 0, prompt: null });
      return;
    }
    this.capture.stop();
  }

  setDelay(ms: number): void {
    this.host.setDelay(ms);
    this.set({ playoutDelayMs: this.host.playoutDelayMs });
  }

  private teardownAudio(): void {
    this.srcNode?.disconnect();
    this.tap?.disconnect();
    void this.ctx?.close();
    this.srcNode = this.tap = this.ctx = null;
  }

  dispose(): void {
    void this.native?.stop();
    this.capture.stop();
    // Native capture has no ended callback, so announce the end here; otherwise the server
    // keeps room.stream and late joiners get a snapshot of a stream that has stopped.
    try {
      this.host.end("host-stopped");
    } catch {
      // socket already gone: resource cleanup below must still run
    }
    this.teardownAudio();
    for (const u of this.unsubs) u();
    this.listeners.clear();
  }
}
