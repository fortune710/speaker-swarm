/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { oemHintFor } from "./oemHints";

describe("oemHintFor", () => {
  test.each([
    ["samsung", "Samsung"],
    ["SAMSUNG", "Samsung"],
    ["Xiaomi", "Xiaomi"],
    ["Redmi", "Xiaomi"],
    ["POCO", "Xiaomi"],
    ["OPPO", "Oppo"],
    ["realme", "Oppo"],
    ["OnePlus", "OnePlus"],
    ["HUAWEI", "Huawei"],
    ["HONOR", "Huawei"],
    ["vivo", "Vivo"],
  ])("%s maps to %s guidance", (manufacturer, vendor) => {
    expect(oemHintFor(manufacturer).vendor).toBe(vendor);
  });

  test("every vendor links to its battery guidance page and has concrete steps", () => {
    for (const m of ["samsung", "xiaomi", "oppo", "oneplus", "huawei", "vivo"]) {
      const hint = oemHintFor(m);
      expect(hint.url).toMatch(/^https:\/\/dontkillmyapp\.com\//);
      expect(hint.steps.length).toBeGreaterThan(0);
    }
  });

  test("unknown or missing manufacturers get generic guidance", () => {
    for (const m of ["Google", "Fairphone", "", null, undefined]) {
      const hint = oemHintFor(m);
      expect(hint.vendor).toBe("Android");
      expect(hint.steps.length).toBeGreaterThan(0);
    }
  });
});

describe("docs/android-oem-battery.md", () => {
  const doc = readFileSync(join(import.meta.dir, "../../../../docs/android-oem-battery.md"), "utf8");

  test.each(["Samsung", "Xiaomi", "Oppo", "OnePlus", "Huawei"])("covers %s", (vendor) => {
    expect(doc).toContain(vendor);
  });
});
