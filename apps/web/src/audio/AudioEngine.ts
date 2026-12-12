import { mark } from "../lib/telemetry";

/**
 * Singleton AudioContext unlocked inside a user gesture.
 * Creates AudioContext({ latencyHint: 'interactive' }) and plays a silent
 * 1-sample buffer to unlock iOS Safari.
 */
export class AudioEngine {
  private static instance: AudioEngine | null = null;
  readonly ctx: AudioContext;
  private nodeGain: GainNode;
  private unlocked = false;

  private constructor() {
    this.ctx = new AudioContext({ latencyHint: "interactive" });
    this.nodeGain = this.ctx.createGain();
    this.nodeGain.gain.value = 1;
    this.nodeGain.connect(this.ctx.destination);
    this.ctx.addEventListener("statechange", () => {
      // Track suspend/resume for playback queueing
    });
  }

  static get(): AudioEngine {
    if (!AudioEngine.instance) {
      AudioEngine.instance = new AudioEngine();
    }
    return AudioEngine.instance;
  }

  static resetForTests(): void {
    void AudioEngine.instance?.ctx.close();
    AudioEngine.instance = null;
  }

  get gain(): GainNode {
    return this.nodeGain;
  }

  /** Must be called synchronously from a user gesture. */
  async unlock(): Promise<void> {
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    if (!this.unlocked) {
      const buf = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.nodeGain);
      src.start(0);
      this.unlocked = true;
    }
    if (this.ctx.state === "running") {
      mark("ctx_running");
    }
  }

  get state(): AudioContextState {
    return this.ctx.state;
  }
}
