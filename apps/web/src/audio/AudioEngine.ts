import { mark } from "../lib/telemetry";
import { DeviceMixer } from "./DeviceMixer";

/** Where Smart Zone Split divides bass from mids/highs (the ticket allows ~120-200 Hz). */
export const ZONE_SPLIT_HZ = 160;

/**
 * Singleton AudioContext unlocked inside a user gesture.
 * Creates AudioContext({ latencyHint: 'interactive' }) and plays a silent
 * 1-sample buffer to unlock iOS Safari.
 *
 * Graph: sources → spatialGain → mixer (optional bass/treble split, then the host's
 * mute/solo/level gate) → userGain → destination.
 * Spatial frames automate `gain` (spatialGain); the transport volume slider
 * owns `userGain` so the two never overwrite each other.
 */
export class AudioEngine {
  private static instance: AudioEngine | null = null;
  readonly ctx: AudioContext;
  private spatialGain: GainNode;
  private masterUserGain: GainNode;
  readonly mixer: DeviceMixer;
  /** Calibration chirps enter here: past the device gate and crossover, so mute/solo/level settings never colour a measurement. */
  readonly calibrationOut: GainNode;
  /** Program audio of a local file, read by Energy-Reactive Surround. Silent: no output. */
  readonly programTap: AnalyserNode;
  private unlocked = false;

  private constructor() {
    this.ctx = new AudioContext({ latencyHint: "interactive" });
    this.spatialGain = this.ctx.createGain();
    this.masterUserGain = this.ctx.createGain();
    this.spatialGain.gain.value = 1;
    this.masterUserGain.gain.value = 1;
    this.mixer = new DeviceMixer(this.ctx, ZONE_SPLIT_HZ);
    this.programTap = this.ctx.createAnalyser();
    this.programTap.fftSize = 2048;
    this.spatialGain.connect(this.mixer.input);
    this.mixer.output.connect(this.masterUserGain);
    this.calibrationOut = this.ctx.createGain();
    this.calibrationOut.connect(this.masterUserGain);
    this.masterUserGain.connect(this.ctx.destination);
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

  /** Spatial / mix automation target (RoomAudioSession writes here). */
  get gain(): GainNode {
    return this.spatialGain;
  }

  /** User master volume (transport slider). */
  get userGain(): GainNode {
    return this.masterUserGain;
  }

  setUserVolume(v: number): void {
    const clamped = Math.max(0, Math.min(1, v));
    const now = this.ctx.currentTime;
    this.masterUserGain.gain.cancelScheduledValues(now);
    this.masterUserGain.gain.setValueAtTime(clamped, now);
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
      src.connect(this.spatialGain);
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
