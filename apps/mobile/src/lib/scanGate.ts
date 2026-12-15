import { type JoinTarget, parseJoinInput } from "./joinLink";

/**
 * Debounce for a camera that reports the same QR code many times a second.
 *
 * `accept` returns a join target the first time a valid code is seen, then locks
 * until `reset()` (call it after a failed join so the user can scan again).
 * `rejected` says whether an unrelated code is new, so the UI shows a hint once.
 */
export function createScanGate() {
  let locked = false;
  let lastRejected: string | null = null;

  return {
    accept(data: string): JoinTarget | null {
      if (locked) return null;
      const target = parseJoinInput(data);
      if (!target) return null;
      locked = true;
      return target;
    },
    rejected(data: string): boolean {
      if (locked || parseJoinInput(data) || data === lastRejected) return false;
      lastRejected = data;
      return true;
    },
    reset(): void {
      locked = false;
      lastRejected = null;
    },
  };
}
