import type { SystemCapture, CaptureState } from "../capture/SystemCapture";
import type { NowPlayingControl, NowPlayingTracker } from "../nowplaying/NowPlayingTracker";
import type { LiveStreamHost } from "./LiveStreamHost";

export interface HostFile {
  uri: string;
  name: string;
  mime: string;
}

export interface SurroundSettings {
  enabled?: boolean;
  presetId?: "noop" | "gentle_drift" | "room_orbit" | "zone_split" | "energy_reactive";
  intensity?: "subtle" | "balanced" | "dramatic";
  speed?: "slow" | "medium" | "dynamic";
}

export interface HostState {
  source: "system-audio" | "file" | null;
  /** A live stream is being relayed. */
  live: boolean;
  /** A file is playing in the room. */
  playing: boolean;
  fileName?: string;
  captureState?: CaptureState;
  playoutDelayMs: number;
  level: number;
  warning?: string;
  error?: string;
}

export interface HostSessionOptions {
  send(message: Record<string, unknown>): void;
  onMessage(handler: (m: { type: string; [k: string]: unknown }) => void): () => void;
  live: LiveStreamHost;
  capture: SystemCapture;
  nowPlaying: NowPlayingTracker;
  hostNowMs(): number;
  upload(file: HostFile): Promise<{ assetId: string }>;
  /** How far ahead of now a file's start is scheduled, so every node can be ready. */
  fileLeadMs?: number;
}

/**
 * The host's source controller: one source at a time (a local file or live system audio),
 * the stream lifecycle, and the surround/transport messages. Source-agnostic like the web
 * `LiveHostSession`; the platform pieces are injected.
 */
export class HostSession {
  private state: HostState = { source: null, live: false, playing: false, playoutDelayMs: 250, level: 0 };
  private listeners = new Set<(s: HostState) => void>();
  private off: () => void;
  private assetId: string | null = null;
  private startedHostMs = 0;
  private startedPosMs = 0;
  private disposed = false;
  private readonly lead: number;

  constructor(private readonly o: HostSessionOptions) {
    this.lead = o.fileLeadMs ?? 2000;
    this.off = o.onMessage((m) => {
      if (m.type === "stream.stats" && typeof m.recommendedDelayMs === "number") {
        if (this.o.live.onNodeStats(m.recommendedDelayMs, m.streamId as string | undefined)) {
          this.set({ playoutDelayMs: this.o.live.playoutDelayMs });
        }
      }
    });
  }

  getState(): HostState {
    return this.state;
  }

  subscribe(l: (s: HostState) => void): () => void {
    this.listeners.add(l);
    l(this.state);
    return () => void this.listeners.delete(l);
  }

  async startSystemAudio(): Promise<void> {
    this.set({ error: undefined, warning: undefined });
    if (!this.o.capture.supported()) {
      this.set({ error: "System audio capture is not supported on this device." });
      return;
    }
    if (this.state.playing) this.pause();
    // Announced before capture starts so the first frames are not dropped.
    this.o.live.begin("system-audio", this.state.playoutDelayMs, "pcm");
    try {
      const ran = await this.o.capture.start({
        onFrame: (bytes, hostMs) => this.o.live.pushPcm16(bytes, hostMs),
        onState: (captureState) => this.set({ captureState }),
        onWarning: (warning) => this.set({ warning }),
        onError: (message) => {
          this.endLive("error");
          this.set({ error: message, live: false, source: null, level: 0 });
        },
      });
      if (!ran) {
        this.endLive("host-stopped");
        return;
      }
      this.set({ source: "system-audio", live: true, playing: false });
      this.o.nowPlaying.setActive(true);
    } catch (e) {
      this.endLive("error");
      this.set({ error: (e as Error).message, live: false, source: null });
    }
  }

  async playFile(file: HostFile): Promise<void> {
    this.set({ error: undefined });
    if (this.state.live) await this.stopLive();
    try {
      const { assetId } = await this.o.upload(file);
      this.assetId = assetId;
      this.startedPosMs = 0;
      this.sendPlay(0);
      this.set({ source: "file", playing: true, live: false, fileName: file.name });
    } catch (e) {
      this.set({ error: (e as Error).message });
    }
  }

  pause(): void {
    if (!this.state.playing || !this.assetId) return;
    const positionMs = this.positionMs();
    this.startedPosMs = positionMs;
    this.o.send({ type: "transport.pause", hostTimeMs: this.o.hostNowMs(), positionMs });
    this.set({ playing: false });
  }

  resume(): void {
    if (this.state.playing || !this.assetId || this.state.source !== "file") return;
    this.sendPlay(this.startedPosMs);
    this.set({ playing: true });
  }

  /** Play the current file again from the start, for every speaker. */
  restart(): void {
    if (this.state.source !== "file" || !this.assetId) return;
    this.sendPlay(0);
    this.set({ playing: true });
  }

  /** Where the file is now (ms): ticks with the host clock while playing, holds when paused. */
  position(): number {
    return this.state.source === "file" && this.state.playing ? this.positionMs() : this.startedPosMs;
  }

  /** Play/pause, next or previous on the phone's own player (system audio only). */
  controlOs(c: NowPlayingControl): Promise<boolean> {
    return this.o.nowPlaying.control(c);
  }

  async stop(): Promise<void> {
    if (this.state.live) await this.stopLive();
    else this.pause();
  }

  setDelay(ms: number): void {
    this.o.live.setDelay(ms);
    this.set({ playoutDelayMs: this.o.live.playoutDelayMs });
  }

  setSurround(s: SurroundSettings): void {
    this.o.send({ type: "surround.set", ...s });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.o.nowPlaying.setActive(false);
    void this.o.capture.stop();
    this.endLive("host-stopped");
    this.off();
    this.listeners.clear();
  }

  private positionMs(): number {
    return Math.max(0, this.startedPosMs + this.o.hostNowMs() - this.startedHostMs);
  }

  private sendPlay(positionMs: number): void {
    this.startedHostMs = this.o.hostNowMs() + this.lead;
    this.startedPosMs = positionMs;
    this.o.send({ type: "transport.play", assetId: this.assetId, hostTimeMs: this.startedHostMs, positionMs });
  }

  private async stopLive(): Promise<void> {
    this.o.nowPlaying.setActive(false);
    await this.o.capture.stop();
    this.endLive("host-stopped");
    this.set({ live: false, source: null, level: 0, captureState: undefined });
  }

  private endLive(reason: "host-stopped" | "error"): void {
    this.o.nowPlaying.setActive(false);
    try {
      this.o.live.end(reason);
    } catch {
      // socket already gone: local state must still reset
    }
  }

  private set(p: Partial<HostState>): void {
    this.state = { ...this.state, ...p };
    for (const l of [...this.listeners]) l(this.state);
  }
}
