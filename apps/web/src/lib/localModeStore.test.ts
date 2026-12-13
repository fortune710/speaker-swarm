import { afterEach, expect, test } from "bun:test";
import { getLocalModeState, resetLocalModeState, setLocalModeState, subscribeLocalMode } from "./localModeStore";

afterEach(resetLocalModeState);

test("starts off with no relay", () => {
  expect(getLocalModeState()).toEqual({ enabled: false });
});

test("notifies subscribers and stops after unsubscribe", () => {
  let calls = 0;
  const off = subscribeLocalMode(() => calls++);
  setLocalModeState({ enabled: true, relayOrigin: "https://192.168.1.20:8443" });
  expect(calls).toBe(1);
  expect(getLocalModeState().relayOrigin).toBe("https://192.168.1.20:8443");
  off();
  resetLocalModeState();
  expect(calls).toBe(1);
});
