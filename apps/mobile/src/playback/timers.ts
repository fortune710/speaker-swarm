export interface Timers {
  /** Run `fn` once after `ms`. Returns a cancel function. */
  once(fn: () => void, ms: number): () => void;
  /** Run `fn` every `ms`. Returns a cancel function. */
  every(fn: () => void, ms: number): () => void;
}

export const realTimers: Timers = {
  once(fn, ms) {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
  every(fn, ms) {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
};
