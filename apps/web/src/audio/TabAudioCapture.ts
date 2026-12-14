/** Browser-tab audio as a live source (DEF-222). Chromium-only in practice. */

export type TabCaptureUnsupportedReason =
  | "insecure-context"
  | "no-getdisplaymedia"
  | "firefox"
  | "safari";

export type TabCaptureSupport =
  | { supported: true }
  | { supported: false; reason: TabCaptureUnsupportedReason; message: string };

export interface CaptureEnv {
  userAgent: string;
  isSecureContext: boolean;
  hasGetDisplayMedia: boolean;
}

export function detectTabCaptureSupport(env: CaptureEnv): TabCaptureSupport {
  const ua = env.userAgent;
  const fail = (reason: TabCaptureUnsupportedReason, message: string): TabCaptureSupport => ({
    supported: false,
    reason,
    message,
  });
  if (!env.isSecureContext) {
    return fail("insecure-context", "Tab audio capture needs a secure (https) connection. Open Swarm Speaker over https and try again.");
  }
  if (/Firefox\//.test(ua)) {
    return fail("firefox", "Firefox can't share a tab's audio. To stream tab audio, host from Chrome or Edge on a computer, or use the Swarm Speaker desktop app.");
  }
  const chromium = /Chrome\/|Chromium\/|CriOS\//.test(ua);
  if (/Safari\//.test(ua) && !chromium) {
    return fail("safari", "Safari can't share a tab's audio. To stream tab audio, host from Chrome or Edge on a computer, or use the Swarm Speaker desktop app.");
  }
  if (!env.hasGetDisplayMedia) {
    return fail("no-getdisplaymedia", "This browser can't capture tab audio (it has no screen-sharing support). Use Chrome or Edge on a computer.");
  }
  return { supported: true };
}

export type TabCaptureErrorCode =
  | "unsupported"
  | "permission-denied"
  | "no-audio-track"
  | "failed";

export class TabCaptureError extends Error {
  constructor(
    readonly code: TabCaptureErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type EndReason = "source-ended" | "host-stopped";

export interface TabCaptureResult {
  /** Audio-only stream. */
  stream: MediaStream;
  surface: "browser" | "window" | "monitor" | "unknown";
  /** Capturing a window/screen can include our own playback and feed back. */
  feedbackRisk: boolean;
  warning?: string;
}

export interface MediaDevicesLike {
  getDisplayMedia(constraints: unknown): Promise<MediaStream>;
}

type TrackLike = MediaStreamTrack;

export class TabAudioCapture {
  private stream: MediaStream | null = null;
  private audio: TrackLike | null = null;
  private listener: (() => void) | null = null;
  private isActive = false;

  constructor(
    private readonly deps: {
      mediaDevices: MediaDevicesLike | undefined;
      env: CaptureEnv;
      onEnded: (reason: EndReason) => void;
    },
  ) {}

  get active(): boolean {
    return this.isActive;
  }

  async start(): Promise<TabCaptureResult> {
    this.release();
    const support = detectTabCaptureSupport(this.deps.env);
    if (!support.supported) throw new TabCaptureError("unsupported", support.message);
    if (!this.deps.mediaDevices?.getDisplayMedia) {
      throw new TabCaptureError("unsupported", "This browser can't capture tab audio.");
    }

    let stream: MediaStream;
    try {
      stream = await this.deps.mediaDevices.getDisplayMedia({
        video: true,
        // Raw audio: any voice processing would mangle music.
        // suppressLocalAudioPlayback is an audio-track constraint: it mutes the captured tab
        // locally so the host does not hear it twice.
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          suppressLocalAudioPlayback: true,
        },
        // Do not offer this page as a source (it would capture our own playback).
        selfBrowserSurface: "exclude",
        systemAudio: "include",
      });
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        throw new TabCaptureError("permission-denied", "Sharing was cancelled or blocked. Choose a tab and click Share.");
      }
      if (name === "NotSupportedError") {
        throw new TabCaptureError("unsupported", "This browser can't capture tab audio.");
      }
      throw new TabCaptureError("failed", `Couldn't start tab capture: ${(e as Error).message}`);
    }

    const audio = stream.getAudioTracks()[0];
    if (!audio) {
      for (const t of stream.getTracks()) t.stop();
      throw new TabCaptureError(
        "no-audio-track",
        "No audio was shared. Pick a Chrome Tab and tick \"Also share tab audio\" before clicking Share.",
      );
    }
    const surface = normalizeSurface(
      (audio.getSettings?.() as { displaySurface?: string } | undefined)?.displaySurface ??
        (stream.getVideoTracks()[0]?.getSettings?.() as { displaySurface?: string } | undefined)?.displaySurface,
    );
    // Only audio is wanted; the browser keeps sharing audio after video stops.
    for (const v of stream.getVideoTracks()) v.stop();

    this.stream = stream;
    this.audio = audio;
    this.isActive = true;
    this.listener = () => this.finish("source-ended");
    audio.addEventListener("ended", this.listener);

    const feedbackRisk = surface === "window" || surface === "monitor";
    return {
      stream,
      surface,
      feedbackRisk,
      warning: feedbackRisk
        ? "You shared a whole window or screen, which can include Swarm Speaker's own playback and cause feedback. Share a single Chrome tab instead."
        : undefined,
    };
  }

  stop(): void {
    if (this.isActive) this.finish("host-stopped");
  }

  private finish(reason: EndReason): void {
    if (!this.isActive) return;
    this.release();
    this.deps.onEnded(reason);
  }

  /** Detach and stop without notifying (used when replacing a capture). */
  private release(): void {
    if (this.audio && this.listener) this.audio.removeEventListener("ended", this.listener);
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.audio = null;
    this.listener = null;
    this.isActive = false;
  }
}

function normalizeSurface(s: string | undefined): TabCaptureResult["surface"] {
  return s === "browser" || s === "window" || s === "monitor" ? s : "unknown";
}
