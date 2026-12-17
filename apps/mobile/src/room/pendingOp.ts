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

/** A `room.created` only answers a create that is still waiting (not one `leave()` cancelled). */
export function acceptCreated(op: PendingOp): boolean {
  return op.pending;
}

/**
 * A `room.joined` is ours if a join is waiting and it names the room we asked for, or if it
 * answers a resume (we hold a resume token). After `leave()` neither holds, so it is dropped.
 */
export function acceptJoined(
  op: PendingOp,
  session: { code: string; resumeToken?: string } | undefined,
  code: string,
): boolean {
  if (session?.resumeToken) return session.code === code;
  if (!op.pending) return false;
  return !session || session.code === code;
}

/** Only an error that answers our join/create retires it; FORBIDDEN is the reply to a stray room.leave. */
export function errorRetiresPending(code: string): boolean {
  return code !== "FORBIDDEN";
}
