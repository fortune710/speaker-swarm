import type { FrameEncoder } from "@swarm/core/stream";
import type { EndReason } from "./TabAudioCapture";

export interface HostTransport {
  sendJson(msg: Record<string, unknown>): void;
  sendBinary(data: Uint8Array): void;
}

export const MIN_DELAY_MS = 150;
export const MAX_DELAY_MS = 500;
export const DEFAULT_DELAY_MS = 250;

export class LiveStreamHost {
  constructor(
    _deps: {
      transport: HostTransport;
      encoder: FrameEncoder;
      newId?: () => string;
      now?: () => number;
    },
  ) {}
  get streamId(): string | null {
    throw new Error("not implemented");
  }
  get playoutDelayMs(): number {
    throw new Error("not implemented");
  }
  begin(_kind: "system-audio" | "browser-tab", _delayMs?: number): void {
    throw new Error("not implemented");
  }
  /** Interleaved 48 kHz stereo f32 from the capture source. */
  pushSamples(_samples: Float32Array, _hostMs: number): void {
    throw new Error("not implemented");
  }
  setDelay(_ms: number): void {
    throw new Error("not implemented");
  }
  /** A node's recommendation (stream.stats). Returns true if the host delay was raised. */
  onNodeStats(_recommendedDelayMs: number): boolean {
    throw new Error("not implemented");
  }
  end(_reason: EndReason | "error"): void {
    throw new Error("not implemented");
  }
}
