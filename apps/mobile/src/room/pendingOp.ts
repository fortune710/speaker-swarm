/**
 * Tracks the one join/create that is waiting on the network. `leave()` cancels it so a connect
 * that finishes afterwards cannot send `room.create` or restore membership, and a disconnect
 * can fail it exactly once.
 */
export class PendingOp {
  private gen = 0;
  private active = false;

  get pending(): boolean {
    return this.active;
  }

  begin(): number {
    this.active = true;
    return ++this.gen;
  }

  isCurrent(token: number): boolean {
    return token === this.gen;
  }

  /** The server answered. */
  complete(): void {
    this.active = false;
  }

  /** Abandon it. Returns whether something was waiting. */
  cancel(): boolean {
    const was = this.active;
    this.gen++;
    this.active = false;
    return was;
  }
}
