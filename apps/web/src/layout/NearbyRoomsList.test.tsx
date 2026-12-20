import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NearbyRoomsList } from "./NearbyRoomsList";

const noop = () => undefined;
const room = (code: string, transports: ("lan" | "bluetooth" | "cloud")[], name?: string) => ({
  code,
  name,
  transports,
  lastSeenMs: 0,
});
const html = (rooms: ReturnType<typeof room>[], canJoin: (r: ReturnType<typeof room>) => boolean = () => true) =>
  renderToStaticMarkup(<NearbyRoomsList rooms={rooms} canJoin={canJoin} onJoin={noop} />);

describe("NearbyRoomsList", () => {
  test("shows a hint instead of an empty list", () => {
    expect(html([])).toMatch(/looking for rooms/i);
  });

  test("one row per room with the name, the code and a badge per route", () => {
    const out = html([room("ABCD", ["lan", "bluetooth"], "Kitchen"), room("WXYZ", ["cloud"])]);
    expect(out).toContain("Kitchen");
    expect(out).toContain("ABCD");
    expect(out).toContain("WXYZ");
    expect(out).toContain("Wi-Fi");
    expect(out).toContain("Bluetooth");
    expect(out).toContain("Internet");
  });

  test("a room this build cannot join is disabled with a reason", () => {
    const out = html([room("ABCD", ["bluetooth"])], () => false);
    expect(out).toContain('disabled=""');
    expect(out).toMatch(/cannot join this way yet|not available/i);
  });
});
