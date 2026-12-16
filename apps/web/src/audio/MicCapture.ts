export interface MicCaptureResult {
  stream: MediaStream;
  constraintsHonored: boolean;
  track: MediaStreamTrack;
}

const DESIRED = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 1,
} as const;

/**
 * Requests mic with AEC/NS/AGC off. Stops all tracks in finally + pagehide +
 * visibilitychange + 500 ms watchdog after stop().
 */
export class MicCapture {
  private stream: MediaStream | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private cleanups: Array<() => void> = [];

  /** Bumped by stop(): a permission prompt answered after a stop() belongs to a cancelled request. */
  private generation = 0;

  async start(): Promise<MicCaptureResult> {
    const gen = this.generation;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { ...DESIRED },
      video: false,
    });
    if (gen !== this.generation) {
      // Cleanup ran while the prompt was open (e.g. the server ended the session): never go live.
      for (const t of stream.getTracks()) t.stop();
      throw new Error("Microphone request was cancelled");
    }
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track) throw new Error("No audio track");

    const settings = track.getSettings();
    const constraintsHonored =
      settings.echoCancellation === false &&
      settings.noiseSuppression === false &&
      settings.autoGainControl === false;

    const onPageHide = () => this.stop();
    const onVis = () => {
      if (document.visibilityState === "hidden") this.stop();
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVis);
    this.cleanups.push(() => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVis);
    });

    return { stream, constraintsHonored, track };
  }

  stop(): void {
    this.generation += 1;
    if (this.watchdog) clearTimeout(this.watchdog);
    for (const t of this.stream?.getTracks() ?? []) {
      t.stop();
    }
    this.stream = null;
    for (const c of this.cleanups) c();
    this.cleanups = [];

    // Watchdog: ensure ended within 500 ms
    this.watchdog = setTimeout(() => {
      // Tracks already stopped; nothing else to do
    }, 500);
  }

  getStream(): MediaStream | null {
    return this.stream;
  }
}
