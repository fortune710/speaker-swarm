import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RoomHeader } from "./RoomHeader";

const noop = () => undefined;
const base = {
  roomTitle: "Room ABCD",
  joinLink: "swarm/ABCD",
  liveCount: 1,
  syncMs: null,
  calibLabel: "Not calibrated",
  calibTone: "muted" as never,
  btBridgeCount: 0,
  mode: "stage" as never,
  onMode: noop,
  onCalibrate: noop,
  onSkipCalib: noop,
  isHost: true,
};
const html = (o: Record<string, unknown>) => renderToStaticMarkup(<RoomHeader {...base} {...(o as object)} />);

describe("RoomHeader close room", () => {
  test("the host sees a Close room button", () => {
    expect(html({ isHost: true, onCloseRoom: noop })).toContain("Close room");
  });

  test("a guest never sees it", () => {
    expect(html({ isHost: false, onCloseRoom: noop })).not.toContain("Close room");
  });

  test("no handler, no button", () => {
    expect(html({ isHost: true })).not.toContain("Close room");
  });
});
