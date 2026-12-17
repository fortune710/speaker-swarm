/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { acceptCreated, acceptJoined, errorRetiresPending, PendingOp } from "./pendingOp";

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

describe("reply ownership", () => {
  test("room.created is accepted only while a create is waiting", () => {
    const op = new PendingOp();
    expect(acceptCreated(op)).toBe(false); // nothing asked for it
    op.begin();
    expect(acceptCreated(op)).toBe(true);
    op.cancel(); // leave()
    expect(acceptCreated(op)).toBe(false);
  });

  test("room.joined is accepted for the join in flight, matching its code", () => {
    const op = new PendingOp();
    op.begin();
    expect(acceptJoined(op, { code: "ABCD", resumeToken: "" }, "ABCD")).toBe(true);
    expect(acceptJoined(op, { code: "ABCD", resumeToken: "" }, "ZZZZ")).toBe(false); // someone else's room
  });

  test("a resume reply is accepted with no join pending", () => {
    const op = new PendingOp();
    expect(acceptJoined(op, { code: "ABCD", resumeToken: "tok" }, "ABCD")).toBe(true);
  });

  test("a late reply after leave (no pending op, no session) is rejected", () => {
    const op = new PendingOp();
    op.begin();
    op.cancel();
    expect(acceptJoined(op, undefined, "ABCD")).toBe(false);
  });

  test("an error from the server retires the operation", () => {
    const op = new PendingOp();
    op.begin();
    op.complete();
    expect(op.cancel()).toBe(false); // a later disconnect has nothing to fail
  });
});

describe("which errors retire the pending op", () => {
  test("a rejected join or create does", () => {
    for (const code of ["ROOM_NOT_FOUND", "ROOM_EXPIRED", "BAD_REQUEST", "ROOM_FULL"]) {
      expect(errorRetiresPending(code)).toBe(true);
    }
  });

  test("FORBIDDEN (a leave on an unbound socket) answers nothing we are waiting for", () => {
    expect(errorRetiresPending("FORBIDDEN")).toBe(false);
  });
});
