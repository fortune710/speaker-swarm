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
    const i = html.indexOf('data-spotlight="true"');
    expect(html.slice(Math.max(0, i - 400), i + 400)).toContain("b");
  });

  test("no spotlight, no marks", () => {
    expect(renderToStaticMarkup(<RoomMap devices={devices} />)).not.toContain("data-spotlight");
  });
});
