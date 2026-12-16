import { describe, expect, test } from "bun:test";
import { guessSpeakerType } from "./platform";

describe("guessSpeakerType", () => {
  test("phones", () => {
    expect(
      guessSpeakerType({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
      }),
    ).toBe("phone");
    expect(
      guessSpeakerType({
        userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36",
      }),
    ).toBe("phone");
  });

  test("tablets: iPad, iPadOS posing as a Mac, and Android without the Mobile token", () => {
    expect(guessSpeakerType({ userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" })).toBe("tablet");
    expect(
      guessSpeakerType({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
        maxTouchPoints: 5,
      }),
    ).toBe("tablet");
    expect(
      guessSpeakerType({
        userAgent: "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 Chrome/120 Safari/537.36",
      }),
    ).toBe("tablet");
  });

  test("laptops and desktops", () => {
    expect(
      guessSpeakerType({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36" }),
    ).toBe("laptop");
    expect(
      guessSpeakerType({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15" }),
    ).toBe("laptop");
    expect(guessSpeakerType({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/120.0" })).toBe("laptop");
  });

  test("an unreadable agent is treated as a phone (the safest: no bass)", () => {
    expect(guessSpeakerType({})).toBe("phone");
  });
});
