import { describe, expect, test } from "bun:test";

import { inspectorWidth, isTablet, TABLET_MIN_WIDTH } from "./breakpoints";

describe("isTablet", () => {
  test("phones and small windows are not tablets", () => {
    expect(isTablet(390)).toBe(false);
    expect(isTablet(TABLET_MIN_WIDTH - 1)).toBe(false);
  });

  test("an iPad in portrait or landscape is a tablet", () => {
    expect(isTablet(TABLET_MIN_WIDTH)).toBe(true);
    expect(isTablet(820)).toBe(true);
    expect(isTablet(1194)).toBe(true);
  });
});

describe("inspectorWidth", () => {
  test("uses the narrow right column on a portrait iPad", () => {
    expect(inspectorWidth(820)).toBe(300);
  });

  test("uses the wide right column once there is room, like the web xl breakpoint", () => {
    expect(inspectorWidth(1366)).toBe(340);
  });
});
