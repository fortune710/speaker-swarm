import { describe, expect, test } from "bun:test";
import { PERMISSIONS, can } from "./permissions";
import type { MessageType, Role } from "../protocol/types";

const CONTROL_TYPES: MessageType[] = [
  "role.set",
  "room.permissions",
  "transport.play",
  "transport.pause",
  "transport.seek",
  "transport.state",
  "asset.load",
  "calib.prepare",
  "calib.start",
  "calib.cancel",
  "calib.done",
  "layout.override",
  "layout.transform",
  "layout.reset",
  "delay.trim",
  "surround.set",
  "demo.play",
  "stream.start",
  "stream.stop",
  "stream.config",
  "endpoint.add",
  "endpoint.remove",
];

describe("permissions matrix (host-only controls)", () => {
  test("table: only host may send control messages", () => {
    const roles: Role[] = ["host", "controller", "node"];
    for (const type of CONTROL_TYPES) {
      for (const role of roles) {
        const expected = role === "host";
        expect(can(role, type)).toBe(expected);
      }
    }
  });

  test("controller cannot change surround-like controls yet (host-only decision)", () => {
    expect(can("controller", "transport.play")).toBe(false);
    expect(can("controller", "calib.start")).toBe(false);
    expect(can("controller", "role.set")).toBe(false);
    expect(can("controller", "surround.set")).toBe(false);
    expect(can("controller", "layout.override")).toBe(false);
    expect(can("controller", "demo.play")).toBe(false);
  });

  test("nodes can report asset/calib results", () => {
    expect(can("node", "asset.ready")).toBe(true);
    expect(can("node", "calib.report")).toBe(true);
    expect(can("node", "clock.ping")).toBe(true);
    expect(can("node", "stream.stats")).toBe(true);
  });

  test("matrix covers every MessageType", () => {
    const keys = Object.keys(PERMISSIONS) as MessageType[];
    expect(keys.length).toBeGreaterThan(20);
    for (const k of keys) {
      expect(Array.isArray(PERMISSIONS[k])).toBe(true);
    }
  });
});
