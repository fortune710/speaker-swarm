import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CloseRoomDialog } from "./CloseRoomDialog";

const noop = () => undefined;
const html = (o: Partial<Parameters<typeof CloseRoomDialog>[0]> = {}) =>
  renderToStaticMarkup(<CloseRoomDialog open onCancel={noop} onConfirm={noop} others={0} {...o} />);

describe("CloseRoomDialog", () => {
  test("renders nothing while closed", () => {
    expect(html({ open: false })).toBe("");
  });

  test("asks before ending the room and offers to keep it", () => {
    const out = html();
    expect(out).toContain('role="alertdialog"');
    expect(out).toContain("Close room");
    expect(out).toContain("Keep room");
  });

  test("says how many people are disconnected, singular and plural", () => {
    expect(html({ others: 0 })).toContain("No one else is in it");
    expect(html({ others: 1 })).toContain("1 other device");
    expect(html({ others: 3 })).toContain("3 other devices");
  });
});
