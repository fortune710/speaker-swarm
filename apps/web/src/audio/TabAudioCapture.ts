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

export function detectTabCaptureSupport(_env: CaptureEnv): TabCaptureSupport {
  throw new Error("not implemented");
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

export class TabAudioCapture {
  constructor(
    _deps: {
      mediaDevices: MediaDevicesLike | undefined;
      env: CaptureEnv;
      onEnded: (reason: EndReason) => void;
    },
  ) {}

  get active(): boolean {
    throw new Error("not implemented");
  }

  async start(): Promise<TabCaptureResult> {
    throw new Error("not implemented");
  }

  stop(): void {
    throw new Error("not implemented");
  }
}
