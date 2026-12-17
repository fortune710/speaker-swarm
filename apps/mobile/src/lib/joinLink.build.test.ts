/// <reference types="bun" />
import { describe, expect, test } from "bun:test";

import { buildJoinLink, parseJoinInput } from "./joinLink";

describe("buildJoinLink (QR / share link for a hosted room)", () => {
  test("round-trips through parseJoinInput with code, token and origin intact", () => {
    const link = buildJoinLink({ origin: "https://swarm.example.com", code: "ABCD", joinToken: "tok-1" });
    expect(parseJoinInput(link)).toEqual({
      code: "ABCD",
      joinToken: "tok-1",
      origin: "https://swarm.example.com",
    });
  });

  test("omits the token when the room has none", () => {
    const link = buildJoinLink({ origin: "https://swarm.example.com", code: "ABCD" });
    expect(link).toBe("https://swarm.example.com/join?c=ABCD");
    expect(parseJoinInput(link)?.joinToken).toBeUndefined();
  });

  test("keeps a LAN origin with its port (local-only hosting)", () => {
    const link = buildJoinLink({ origin: "http://192.168.1.20:8123", code: "WXYZ", joinToken: "a b&c" });
    expect(link.startsWith("http://192.168.1.20:8123/join?")).toBe(true);
    expect(parseJoinInput(link)?.joinToken).toBe("a b&c"); // special characters are encoded, not broken
  });

  test("ignores a trailing slash and any path on the origin", () => {
    expect(buildJoinLink({ origin: "https://swarm.example.com/", code: "ABCD" })).toBe(
      "https://swarm.example.com/join?c=ABCD",
    );
    expect(buildJoinLink({ origin: "https://swarm.example.com/app?x=1", code: "ABCD" })).toBe(
      "https://swarm.example.com/join?c=ABCD",
    );
  });

  test("throws on an origin that is not a URL instead of producing a broken QR", () => {
    expect(() => buildJoinLink({ origin: "not a url", code: "ABCD" })).toThrow();
  });
});
