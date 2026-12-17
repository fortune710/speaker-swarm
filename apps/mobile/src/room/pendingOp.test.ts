/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { PendingOp } from "./pendingOp";

describe("PendingOp", () => {
  test("the latest operation is current and pending until it completes", () => {
    const op = new PendingOp();
    const t = op.begin();
    expect(op.isCurrent(t)).toBe(true);
    expect(op.pending).toBe(true);
    op.complete();
    expect(op.pending).toBe(false);
  });

  test("starting another makes the earlier one stale", () => {
    const op = new PendingOp();
    const a = op.begin();
    const b = op.begin();
    expect(op.isCurrent(a)).toBe(false);
    expect(op.isCurrent(b)).toBe(true);
  });

  test("cancel (leave) makes a connect that is still in flight stale", () => {
    const op = new PendingOp();
    const t = op.begin();
    op.cancel();
    expect(op.isCurrent(t)).toBe(false);
    expect(op.pending).toBe(false);
  });

  test("cancel reports whether something was pending (so a disconnect can fail it once)", () => {
    const op = new PendingOp();
    expect(op.cancel()).toBe(false);
    op.begin();
    expect(op.cancel()).toBe(true);
    expect(op.cancel()).toBe(false);
  });
});
