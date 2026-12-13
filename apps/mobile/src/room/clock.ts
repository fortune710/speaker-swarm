/** Monotonic-ish wall clock in ms: performance.now() anchored to the epoch at startup. */
const originMs = Date.now() - performance.now();

export function nowMs(): number {
  return originMs + performance.now();
}
