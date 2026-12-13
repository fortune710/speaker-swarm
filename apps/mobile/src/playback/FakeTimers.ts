import type { Timers } from "./timers";

interface Item {
  at: number;
  fn: () => void;
  every?: number;
  cancelled: boolean;
}

/** Manual clock + timers for tests. `advance` runs everything that comes due, in order. */
export class FakeTimers implements Timers {
  now = 100_000;
  private items: Item[] = [];

  once(fn: () => void, ms: number): () => void {
    return this.add({ at: this.now + ms, fn, cancelled: false });
  }

  every(fn: () => void, ms: number): () => void {
    return this.add({ at: this.now + ms, fn, every: ms, cancelled: false });
  }

  private add(item: Item): () => void {
    this.items.push(item);
    return () => {
      item.cancelled = true;
    };
  }

  pendingCount(): number {
    return this.items.filter((i) => !i.cancelled).length;
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      const due = this.items
        .filter((i) => !i.cancelled && i.at <= target)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.now = due.at;
      if (due.every) due.at += due.every;
      else due.cancelled = true;
      due.fn();
    }
    this.now = target;
    this.items = this.items.filter((i) => !i.cancelled);
  }
}
