export type CaptureState = "idle" | "needs-permission" | "capturing" | "recovering" | "no-device";

export interface CaptureHandlers {
  /** One 20 ms, 48 kHz stereo PCM16 frame, stamped on the host clock. */
  onFrame(bytes: Uint8Array, hostMs: number): void;
  onState(s: CaptureState): void;
  /** Capture works with a limitation (an app opts out of capture, for example). */
  onWarning?(message: string): void;
  /** Capture cannot continue and retrying will not help. */
  onError?(message: string): void;
}

/** The native capture surface (Android AudioPlaybackCapture; iOS ReplayKit extension later). */
export interface CaptureApi {
  supported(): boolean;
  /** Shows the OS consent prompt, then starts capturing. Rejects when the user declines. */
  start(): Promise<void>;
  stop(): Promise<void>;
  /** The native clock the frame times use. */
  nowMs(): number;
  onFrame(l: (bytes: Uint8Array, nativeMs: number) => void): () => void;
  onState(l: (s: CaptureState) => void): () => void;
  onWarning(l: (m: string) => void): () => void;
  onError(l: (m: string) => void): () => void;
}

/** Same lifecycle as the web `NativeCapture`: a stop or a newer start cancels one still pending. */
export class SystemCapture {
  private offs: (() => void)[] = [];
  private isActive = false;
  private pending = false;
  private gen = 0;

  constructor(private readonly o: { api: CaptureApi; hostNowMs: () => number }) {}

  supported(): boolean {
    return this.o.api.supported();
  }

  get active(): boolean {
    return this.isActive;
  }

  /** Resolves true when capture is running; false when a stop or newer start cancelled it. */
  async start(h: CaptureHandlers): Promise<boolean> {
    const { api } = this.o;
    if (!api.supported()) throw new Error("System audio capture is not supported on this device");
    await this.stop();
    const gen = ++this.gen;
    this.pending = true;
    const offset = this.o.hostNowMs() - api.nowMs();
    this.offs = [
      api.onFrame((b, nativeMs) => h.onFrame(b, nativeMs + offset)),
      api.onState((s) => h.onState(s)),
      api.onWarning((m) => h.onWarning?.(m)),
      api.onError((m) => {
        h.onError?.(m);
        void this.stop();
      }),
    ];
    try {
      await api.start();
    } catch (e) {
      if (gen === this.gen) {
        this.pending = false;
        this.drop();
      }
      throw e;
    }
    if (gen !== this.gen) {
      // Cancelled while the consent prompt was open: end the capture that now exists.
      await api.stop();
      return false;
    }
    this.pending = false;
    this.isActive = true;
    return true;
  }

  async stop(): Promise<void> {
    if (!this.isActive && !this.pending) return;
    this.gen++;
    this.isActive = false;
    this.pending = false;
    this.drop();
    await this.o.api.stop();
  }

  private drop(): void {
    for (const off of this.offs.splice(0)) off();
  }
}
