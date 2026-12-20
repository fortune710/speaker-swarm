import { describe, expect, test } from "bun:test";

import { activeNavName, contentWidth, NAV_ITEMS, roomCardSummary, sidebarWidth, tabBarClearance, usesSidebar } from "./chrome";

describe("usesSidebar", () => {
  test("only an iPad swaps the tab bar for the sidebar", () => {
    expect(usesSidebar("ios", true)).toBe(true);
    expect(usesSidebar("ios", false)).toBe(false);
    expect(usesSidebar("android", false)).toBe(false);
    expect(usesSidebar("android", true)).toBe(false);
  });
});

describe("sidebarWidth", () => {
  test("is 250 pt, widening to 288 pt on wide windows like the web lg/xl breakpoints", () => {
    expect(sidebarWidth(820)).toBe(250);
    expect(sidebarWidth(1366)).toBe(288);
  });

  test("contentWidth is what is left beside it", () => {
    expect(contentWidth(1316)).toBe(1316 - 288);
    expect(contentWidth(820)).toBe(820 - 250);
  });
});

describe("NAV_ITEMS", () => {
  test("lists the four tab screens in tab order", () => {
    expect(NAV_ITEMS.map((i) => [i.name, i.label])).toEqual([
      ["index", "Join"],
      ["host", "Host"],
      ["room", "Room"],
      ["settings", "Settings"],
    ]);
  });

  test("each item links to its tab route", () => {
    expect(NAV_ITEMS.map((i) => i.href)).toEqual(["/", "/host", "/room", "/settings"]);
  });
});

describe("roomCardSummary", () => {
  test("pluralises the speaker count", () => {
    expect(roomCardSummary(1)).toBe("1 speaker · Live");
    expect(roomCardSummary(3)).toBe("3 speakers · Live");
  });
});

describe("tabBarClearance", () => {
  test("reserves room for the floating tab bar only when there is one", () => {
    expect(tabBarClearance(true, 20)).toBe(112 + 20);
    expect(tabBarClearance(false, 20)).toBe(0);
  });
});

describe("activeNavName", () => {
  test("reads the focused tab from the route segments", () => {
    expect(activeNavName(["(tabs)", "host"])).toBe("host");
    expect(activeNavName(["(tabs)", "settings"])).toBe("settings");
  });

  test("the tab group's root is the Join screen", () => {
    expect(activeNavName(["(tabs)"])).toBe("index");
    expect(activeNavName([])).toBe("index");
  });
});
