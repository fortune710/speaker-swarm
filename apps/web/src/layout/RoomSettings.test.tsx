import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RoomSettingsDialog, roomSettingsPlatform } from "./RoomSettings";

const noop = () => undefined;
const base = { open: true, onClose: noop, onSelect: noop, mode: "cloud" as const, bluetoothAvailable: true };
const html = (o: Partial<Parameters<typeof RoomSettingsDialog>[0]> & { platform: "desktop" | "browser" }) =>
  renderToStaticMarkup(<RoomSettingsDialog {...base} {...o} />);

describe("RoomSettingsDialog", () => {
  test("renders nothing while closed", () => {
    expect(html({ platform: "desktop", open: false })).toBe("");
  });

  test("shows the three connection modes as a dialog with a plain line each", () => {
    const out = html({ platform: "desktop" });
    expect(out).toContain('role="dialog"');
    expect(out).toContain("Cloud");
    expect(out).toContain("Local network");
    expect(out).toContain("Bluetooth");
    expect(out).toContain("no internet");
  });

  test("marks the current mode as selected", () => {
    const out = html({ platform: "desktop", mode: "lan" });
    expect(out).toMatch(/aria-checked="true"[^>]*>[\s\S]*?Local network/);
    expect((out.match(/aria-checked="true"/g) ?? []).length).toBe(1);
  });

  test("in a plain browser only Cloud can be picked and the others say why", () => {
    const out = html({ platform: "browser" });
    expect((out.match(/disabled=""/g) ?? []).length).toBe(2);
    expect(out).toContain("desktop app");
  });

  test("Bluetooth stays disabled with its own reason until the link is available", () => {
    const out = html({ platform: "desktop", bluetoothAvailable: false });
    expect((out.match(/disabled=""/g) ?? []).length).toBe(1);
    expect(out).toContain("not available yet");
  });

  test("Bluetooth rooms warn that browsers cannot join them", () => {
    expect(html({ platform: "desktop" })).toMatch(/app only|only the Swarm app/i);
  });

  test("while a room is live the choice is locked and explains that a new room is needed", () => {
    const out = html({ platform: "desktop", live: true });
    expect((out.match(/disabled=""/g) ?? []).length).toBe(3);
    expect(out).toMatch(/close the room/i);
  });
});

describe("roomSettingsPlatform", () => {
  test("desktop only inside the desktop app on a desktop OS, browser otherwise", () => {
    expect(roomSettingsPlatform({ isTauri: true, os: "macos" })).toBe("desktop");
    expect(roomSettingsPlatform({ isTauri: false, os: "macos" })).toBe("browser");
    expect(roomSettingsPlatform({ isTauri: true, os: "ios" })).toBe("browser");
  });
});

describe("RoomSettingsDialog while the room is running", () => {
  test("offers a Close room button so the mode can be changed", () => {
    const out = html({ platform: "desktop", live: true, onCloseRoom: noop });
    expect(out).toContain("Close room");
  });

  test("has no Close room button before a room exists", () => {
    expect(html({ platform: "desktop", onCloseRoom: noop })).not.toContain("Close room");
  });

  test("has no Close room button when no handler is given", () => {
    expect(html({ platform: "desktop", live: true })).not.toContain("Close room");
  });
});
