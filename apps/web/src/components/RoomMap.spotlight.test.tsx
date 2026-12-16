import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RoomMap, type MapDevice } from "./RoomMap";

const device = (nodeId: string, x: number, y: number): MapDevice => ({
  nodeId,
  x,
  y,
  label: nodeId,
  role: "node",
  calibrated: true,
  connected: true,
}) as MapDevice;

const devices = [device("a", 0, 0), device("b", 4, 0), device("c", 2, 3)];

describe("RoomMap spotlight pulse", () => {
  test("a speaker in the spotlight is marked, the others are not", () => {
    const html = renderToStaticMarkup(<RoomMap devices={devices} spotlightNodeIds={["b"]} />);
    const marks = html.match(/data-spotlight="true"/g) ?? [];
    expect(marks.length).toBe(1);
    // The mark sits in the device group whose position matches "b", not another device's.
    const pos = (h: string) =>
      (h.split("<g ").find((g) => g.includes('data-spotlight="true"')) ?? "").match(
        /translate\(([-\d.]+),([-\d.]+)\)/,
      )?.[0];
    const forB = pos(html);
    expect(forB).toBeDefined();
    for (const other of ["a", "c"]) {
      const h = renderToStaticMarkup(<RoomMap devices={devices} spotlightNodeIds={[other]} />);
      expect(pos(h)).not.toBe(forB);
    }
  });

  test("no spotlight, no marks", () => {
    expect(renderToStaticMarkup(<RoomMap devices={devices} />)).not.toContain("data-spotlight");
  });
});
