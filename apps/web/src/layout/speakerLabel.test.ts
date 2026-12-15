import { describe, expect, test } from "bun:test";
import type { PresenceNode } from "@swarm/core";
import { deviceKindFor, isBluetoothNode, roleLabel } from "./SpeakerRow";

const node = (over: Partial<PresenceNode> = {}): PresenceNode => ({
  nodeId: "n",
  role: "node",
  connected: true,
  lastSeenHostMs: 0,
  ...over,
});

describe("Bluetooth speaker rows", () => {
  test("a speaker the host drives is Bluetooth whatever its measured delay", () => {
    expect(isBluetoothNode(node({ speakerType: "bluetooth_speaker", virtual: true }), 0)).toBe(true);
  });
  test("a phone is Bluetooth only when its delay looks like a bridge", () => {
    expect(isBluetoothNode(node(), 20)).toBe(false);
    expect(isBluetoothNode(node(), 120)).toBe(true);
  });
  test("the label says Bluetooth speaker for host-driven speakers and BT bridge for bridged phones", () => {
    expect(roleLabel(node({ speakerType: "bluetooth_speaker", virtual: true }), true)).toBe("Bluetooth speaker");
    expect(roleLabel(node(), true)).toBe("BT bridge");
  });
  test("host-driven speakers use the speaker glyph", () => {
    expect(deviceKindFor(node({ speakerType: "bluetooth_speaker", virtual: true }), true)).toBe("speaker");
  });
});
