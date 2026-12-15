import type { PlayerPort } from "./PlayerPort";
import type { Timers } from "./timers";

export interface InterruptionDetectorOptions {
  player: PlayerPort;
  timers: Timers;
  /** The OS interrupted playback (call, Siri, another app, route loss). */
  onInterrupted: () => void;
  /** The OS resumed playback by itself; it restarts where it paused, so the caller must resync. */
  onResumed: () => void;
  /** The audio service was reset; players and position must be rebuilt/resynced. */
  onReset: () => void;
  /** How long playback must stay resumed before it is reported (absorbs flapping). */
  debounceMs?: number;
}

/**
 * expo-audio exposes no interruption event, so interruptions are inferred
 * from status: the player stopped while the app still wants it playing, and
 * (when the OS restarts it) started again without the app asking. The
 * PlayerPort's intent flag is what tells those apart from our own play/pause.
 */
export class InterruptionDetector {
  private interrupted = false;
  private prevPlaying = false;
  private resetSeen = false;
  private cancelResume: (() => void) | null = null;
  private readonly off: () => void;
  private readonly debounceMs: number;

  constructor(private readonly opts: InterruptionDetectorOptions) {
    this.debounceMs = opts.debounceMs ?? 100;
    this.off = opts.player.onStatus((status, intended) => {
      if (status.mediaServicesDidReset) {
        if (!this.resetSeen) {
          this.resetSeen = true;
          opts.onReset();
        }
      } else {
        this.resetSeen = false;
      }

      const wasPlaying = this.prevPlaying;
      this.prevPlaying = status.playing;

      if (!intended) {
        // The app itself stopped the player (host pause, leave): nothing is pending.
        this.clearResume();
        this.interrupted = false;
        return;
      }

      if (status.playing) {
        if (this.interrupted) this.scheduleResume();
        return;
      }

      if (status.isBuffering || status.didJustFinish || !status.isLoaded) return;
      if (this.interrupted) {
        this.clearResume(); // flapped back off before the resume was reported
        return;
      }
      if (wasPlaying) {
        this.interrupted = true;
        opts.onInterrupted();
      }
    });
  }

  get isInterrupted(): boolean {
    return this.interrupted;
  }

  dispose(): void {
    this.off();
    this.clearResume();
  }

  private scheduleResume(): void {
    if (this.cancelResume) return;
    this.cancelResume = this.opts.timers.once(() => {
      this.cancelResume = null;
      this.interrupted = false;
      this.opts.onResumed();
    }, this.debounceMs);
  }

  private clearResume(): void {
    this.cancelResume?.();
    this.cancelResume = null;
  }
}
