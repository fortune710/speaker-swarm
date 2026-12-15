import { describe, expect, test } from "bun:test";
import { newDevicesToOffer } from "./newDevices";

const real = (id: string) => ({ nodeId: id, connected: true });
const placed = (id: string, calibrated = true) => ({ nodeId: id, calibrated });

describe("newDevicesToOffer", () => {
  const layout = [placed("a"), placed("b"), placed("c")];

  test("a device that joins a calibrated room is offered quick calibration", () => {
    expect(newDevicesToOffer([real("a"), real("b"), real("c")], [...[real("a"), real("b"), real("c")], real("d")], layout)).toEqual(["d"]);
  });

  test("nothing is offered before the room has been calibrated", () => {
    expect(newDevicesToOffer([real("a")], [real("a"), real("d")], [placed("a", false), placed("b", false)])).toEqual([]);
  });

  test("devices that were already there, or already placed, are not offered again", () => {
    const now = [real("a"), real("b"), real("c")];
    expect(newDevicesToOffer(now, now, layout)).toEqual([]);
    expect(newDevicesToOffer(now, [...now, real("e")], [...layout, placed("e")])).toEqual([]);
  });

  test("speakers that are not real devices (Bluetooth endpoints) and disconnected ones are skipped", () => {
    expect(newDevicesToOffer([real("a")], [real("a"), { nodeId: "ep:bt1", connected: true }], layout)).toEqual([]);
    expect(newDevicesToOffer([real("a")], [real("a"), { nodeId: "z", connected: false }], layout)).toEqual([]);
  });
});
