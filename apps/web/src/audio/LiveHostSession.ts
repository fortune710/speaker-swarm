import { energyBus } from "./energyBus";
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
  /** Bumped on dispose/end; a tab startup that sees a newer value was cancelled. */
  private startToken = 0;
  private starting = false;
  /** Native capture is starting: its first level events may arrive before `live` is set. */
  private nativeStartingId = 0;
  /** Bumped only by startNative(): tells a cancelled start whether a newer one now owns the capture. */
  private nativeStarts = 0;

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
        this.startToken++; // a startup still in flight is no longer wanted
        try {
          this.host.end(reason);
        } catch {
          // Socket already gone: the stop message cannot be sent, but local state must still reset.
        }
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

  /** The file tap stays quiet only while live capture is, or is about to be, the source. */
  private syncEnergyBus(): void {
    energyBus.setLive(this, this.state.live || this.nativeStartingId !== 0);
  }

  private set(p: Partial<LiveHostState>): void {
    this.state = { ...this.state, ...p };
    this.syncEnergyBus();
    for (const l of this.listeners) l(this.state);
  }

  async startTab(): Promise<void> {
    if (this.starting) return; // concurrent starts must not overwrite graph ownership
    this.starting = true;
    const token = ++this.startToken;
    const stale = () => token !== this.startToken;
    try {
      this.set({ error: undefined, warning: undefined });
      let res: TabCaptureResult;
      try {
        res = await this.capture.start();
      } catch (e) {
        this.set({ error: (e as Error).message });
        return;
      }
      let ctx: AudioContext | null = null;
      try {
        if (stale()) {
          this.capture.stop();
          return;
        }
        // A dedicated 48 kHz context: the browser resamples for us, so frames are always 48 kHz.
        ctx = new AudioContext({ sampleRate: 48_000 });
        await ctx.audioWorklet.addModule("/worklets/captureTap.worklet.js");
        if (stale()) {
          void ctx.close();
          this.capture.stop();
          return;
        }
        const tap = new AudioWorkletNode(ctx, "capture-tap", { numberOfOutputs: 0, channelCount: 2 });
        const src = ctx.createMediaStreamSource(res.stream);
        src.connect(tap);
        this.ctx = ctx;
        this.tap = tap;
        this.srcNode = src;
        this.host.begin("browser-tab", this.state.playoutDelayMs);
        const live = ctx;
        tap.port.onmessage = (ev: MessageEvent<{ samples: Float32Array; contextTime: number }>) => {
          // context time → host time: this tab's clock + (host offset applied by the room session)
          const hostMs = this.hostNowMs() - (live.currentTime - ev.data.contextTime) * 1000;
          this.host.pushSamples(ev.data.samples, hostMs);
          // The energy analyser takes mono: one power-preserving sample per interleaved L/R frame, so
          // opposite-phase channels do not cancel to silence.
          const inter = ev.data.samples;
          const mono = new Float32Array(inter.length >> 1);
          for (let i = 0; i < mono.length; i++) mono[i] = Math.sqrt((inter[2 * i]! ** 2 + inter[2 * i + 1]! ** 2) / 2);
          energyBus.feed(mono, 48_000);
          let peak = 0;
          for (const v of ev.data.samples) peak = Math.max(peak, Math.abs(v));
          this.set({ level: Math.max(peak, this.state.level * 0.9) });
        };
        this.set({ live: true, source: "browser-tab", warning: res.warning });
      } catch (e) {
        // Audio setup failed after the user shared: release the capture and the context so the
        // browser's sharing indicator goes away, and tell the user.
        if (this.ctx !== ctx) void ctx?.close();
        this.capture.stop();
        this.set({ error: (e as Error).message, live: false, source: null });
      }
    } finally {
      this.starting = false;
      this.syncEnergyBus();
    }
  }

  /** Desktop only: capture the system's audio output natively. */
  async startNative(): Promise<void> {
    if (!this.native) return;
    this.set({ error: undefined, warning: undefined, prompt: null });
    const token = ++this.startToken;
    const mine = ++this.nativeStarts;
    // Announced before capture starts so the first frames are not dropped.
    this.host.begin("system-audio", this.state.playoutDelayMs, "opus");
    this.nativeStartingId = mine;
    energyBus.setLive(this, true);
    try {
      const ran = await this.native.start({
        onFrame: (b) => this.host.relayFrame(b),
        onLevel: (l) => {
          const lin = Number.isFinite(l.peakDb) ? 10 ** (l.peakDb / 20) : 0;
          this.set({ level: Math.min(1, lin) });
          energyBus.feedPeak(Math.min(1, lin), 20); // one level per 20 ms native frame
        },
        onState: (captureState) => this.set({ captureState }),
        onPrompt: (prompt) => this.set({ prompt }),
        onWarning: (warning) => this.set({ warning }),
        onError: (message) => {
          // Terminal: the backend gave up. Say why and end the stream instead of leaving the
          // host "live" on silence behind a reconnecting message.
          void this.native?.stop();
          try {
            this.host.end("error");
          } catch {
            // socket already gone
          }
          this.set({ error: message, live: false, source: null, level: 0, prompt: null });
        },
      });
      // dispose()/stop()/a newer start cancelled this one: publish nothing.
      if (!ran || token !== this.startToken) {
        // A newer startNative() superseded this one and now owns the capture and the stream.
        if (mine !== this.nativeStarts) return;
        if (this.nativeStartingId === mine) this.nativeStartingId = 0;
        this.syncEnergyBus();
        void this.native.stop();
        try {
          this.host.end("host-stopped");
        } catch {
          // socket already gone
        }
        return;
      }
      if (this.nativeStartingId === mine) this.nativeStartingId = 0;
      this.set({ live: true, source: "system-audio" });
    } catch (e) {
      if (this.nativeStartingId === mine) this.nativeStartingId = 0;
      this.syncEnergyBus();
      if (token !== this.startToken) return;
      this.host.end("error");
      this.set({ error: (e as Error).message, live: false, source: null });
    }
  }

  stop(): void {
    if (this.state.source === "system-audio") {
      void this.native?.stop();
      try {
        this.host.end("host-stopped");
      } finally {
        this.set({ live: false, source: null, level: 0, prompt: null });
      }
      return;
    }
    this.capture.stop();
  }

  /** Desktop only: re-attempt capture after the user changed an OS permission. */
  retryNative(): void {
    void this.native?.retry();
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
    this.startToken++;
    this.nativeStartingId = 0;
    this.state = { ...this.state, live: false };
    this.syncEnergyBus();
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
