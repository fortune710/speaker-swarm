export type TransportCommand =
  | { kind: "play"; hostTimeMs: number; positionMs: number; assetId: string }
  | { kind: "pause"; hostTimeMs: number; positionMs: number }
  | { kind: "seek"; hostTimeMs: number; positionMs: number }
  | { kind: "resume"; hostTimeMs: number; positionMs: number };

export interface TransportState {
  playing: boolean;
  assetId: string | null;
  /** Media position at `anchorHostMs`. */
  positionMs: number;
  anchorHostMs: number;
  rate: number;
}

/**
 * Shared host-time timeline. Commands include absolute host times with a
 * recommended 300–500 ms lead for scheduling.
 */
export class Transport {
  private state: TransportState = {
    playing: false,
    assetId: null,
    positionMs: 0,
    anchorHostMs: 0,
    rate: 1,
  };

  getState(): TransportState {
    return { ...this.state };
  }

  apply(cmd: TransportCommand): TransportState {
    switch (cmd.kind) {
      case "play":
      case "resume":
        this.state = {
          playing: true,
          assetId: cmd.kind === "play" ? cmd.assetId : this.state.assetId,
          positionMs: cmd.positionMs,
          anchorHostMs: cmd.hostTimeMs,
          rate: this.state.rate,
        };
        break;
      case "pause":
        this.state = {
          ...this.state,
          playing: false,
          positionMs: cmd.positionMs,
          anchorHostMs: cmd.hostTimeMs,
        };
        break;
      case "seek":
        this.state = {
          ...this.state,
          positionMs: cmd.positionMs,
          anchorHostMs: cmd.hostTimeMs,
        };
        break;
    }
    return this.getState();
  }

  setRate(rate: number): void {
    this.state.rate = rate;
  }

  /** Media position (ms) at an absolute host time. */
  positionAt(hostTimeMs: number): number {
    if (!this.state.playing) return this.state.positionMs;
    const elapsed = (hostTimeMs - this.state.anchorHostMs) * this.state.rate;
    return Math.max(0, this.state.positionMs + elapsed);
  }
}

/** Recommended scheduling lead before hostTimeMs. */
export const SCHEDULE_LEAD_MS = 400;
