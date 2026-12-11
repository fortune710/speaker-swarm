/**
 * Minimal Redis command surface used by RedisStateStore.
 * Implemented by Bun's RedisClient in production and by MemoryRedis in tests.
 */
export interface RedisCommands {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<"OK" | null | unknown>;
  del(...keys: string[]): Promise<number>;
  exists(...keys: string[]): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  ttl(key: string): Promise<number>;
  hset(key: string, field: string, value: string): Promise<number>;
  hget(key: string, field: string): Promise<string | null>;
  hgetall(key: string): Promise<Record<string, string> | null>;
  hdel(key: string, ...fields: string[]): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<number>;
  srem(key: string, ...members: string[]): Promise<number>;
  smembers(key: string): Promise<string[]>;
  /** Optional; used only by tests / diagnostics. */
  keys?(pattern: string): Promise<string[]>;
  close?(): void;
}

/**
 * In-memory Redis double for unit tests (no Redis server required).
 * Supports the subset of commands RedisStateStore relies on, including TTLs.
 */
export class MemoryRedis implements RedisCommands {
  private strings = new Map<string, { value: string; expiresAt: number | null }>();
  private hashes = new Map<string, { fields: Map<string, string>; expiresAt: number | null }>();
  private sets = new Map<string, { members: Set<string>; expiresAt: number | null }>();

  /** Test hook: advance logical clock. */
  nowMs = () => Date.now();

  private purge(): void {
    const now = this.nowMs();
    for (const [k, v] of this.strings) {
      if (v.expiresAt !== null && v.expiresAt <= now) this.strings.delete(k);
    }
    for (const [k, v] of this.hashes) {
      if (v.expiresAt !== null && v.expiresAt <= now) this.hashes.delete(k);
    }
    for (const [k, v] of this.sets) {
      if (v.expiresAt !== null && v.expiresAt <= now) this.sets.delete(k);
    }
  }

  private setExpiry(key: string, seconds: number): void {
    const expiresAt = seconds > 0 ? this.nowMs() + seconds * 1000 : null;
    const s = this.strings.get(key);
    if (s) s.expiresAt = expiresAt;
    const h = this.hashes.get(key);
    if (h) h.expiresAt = expiresAt;
    const set = this.sets.get(key);
    if (set) set.expiresAt = expiresAt;
  }

  async get(key: string): Promise<string | null> {
    this.purge();
    return this.strings.get(key)?.value ?? null;
  }

  async set(
    key: string,
    value: string,
    ...args: Array<string | number>
  ): Promise<"OK"> {
    this.purge();
    let expiresAt: number | null = null;
    for (let i = 0; i < args.length; i++) {
      const a = String(args[i]).toUpperCase();
      if (a === "EX" && typeof args[i + 1] === "number") {
        expiresAt = this.nowMs() + Number(args[i + 1]) * 1000;
        i++;
      } else if (a === "PX" && typeof args[i + 1] === "number") {
        expiresAt = this.nowMs() + Number(args[i + 1]);
        i++;
      }
    }
    this.strings.set(key, { value, expiresAt });
    // Setting a string key clears other types at same key (Redis semantics-ish)
    this.hashes.delete(key);
    this.sets.delete(key);
    return "OK";
  }

  async del(...keys: string[]): Promise<number> {
    this.purge();
    let n = 0;
    for (const key of keys) {
      if (this.strings.delete(key)) n++;
      if (this.hashes.delete(key)) n++;
      if (this.sets.delete(key)) n++;
    }
    return n;
  }

  async exists(...keys: string[]): Promise<number> {
    this.purge();
    let n = 0;
    for (const key of keys) {
      if (this.strings.has(key) || this.hashes.has(key) || this.sets.has(key)) n++;
    }
    return n;
  }

  async expire(key: string, seconds: number): Promise<number> {
    this.purge();
    if (!this.strings.has(key) && !this.hashes.has(key) && !this.sets.has(key)) {
      return 0;
    }
    this.setExpiry(key, seconds);
    return 1;
  }

  async ttl(key: string): Promise<number> {
    this.purge();
    const entry =
      this.strings.get(key) ??
      this.hashes.get(key) ??
      this.sets.get(key);
    if (!entry) return -2;
    if (entry.expiresAt === null) return -1;
    return Math.max(0, Math.ceil((entry.expiresAt - this.nowMs()) / 1000));
  }

  async hset(key: string, field: string, value: string): Promise<number> {
    this.purge();
    let h = this.hashes.get(key);
    if (!h) {
      h = { fields: new Map(), expiresAt: null };
      this.hashes.set(key, h);
      this.strings.delete(key);
      this.sets.delete(key);
    }
    const created = h.fields.has(field) ? 0 : 1;
    h.fields.set(field, value);
    return created;
  }

  async hget(key: string, field: string): Promise<string | null> {
    this.purge();
    return this.hashes.get(key)?.fields.get(field) ?? null;
  }

  async hgetall(key: string): Promise<Record<string, string> | null> {
    this.purge();
    const h = this.hashes.get(key);
    if (!h || h.fields.size === 0) return null;
    const out: Record<string, string> = {};
    for (const [f, v] of h.fields) out[f] = v;
    return out;
  }

  async hdel(key: string, ...fields: string[]): Promise<number> {
    this.purge();
    const h = this.hashes.get(key);
    if (!h) return 0;
    let n = 0;
    for (const f of fields) {
      if (h.fields.delete(f)) n++;
    }
    if (h.fields.size === 0) this.hashes.delete(key);
    return n;
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    this.purge();
    let s = this.sets.get(key);
    if (!s) {
      s = { members: new Set(), expiresAt: null };
      this.sets.set(key, s);
      this.strings.delete(key);
      this.hashes.delete(key);
    }
    let n = 0;
    for (const m of members) {
      if (!s.members.has(m)) {
        s.members.add(m);
        n++;
      }
    }
    return n;
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    this.purge();
    const s = this.sets.get(key);
    if (!s) return 0;
    let n = 0;
    for (const m of members) {
      if (s.members.delete(m)) n++;
    }
    if (s.members.size === 0) this.sets.delete(key);
    return n;
  }

  async smembers(key: string): Promise<string[]> {
    this.purge();
    return [...(this.sets.get(key)?.members ?? [])];
  }

  async keys(pattern: string): Promise<string[]> {
    this.purge();
    const re = new RegExp(
      `^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
    );
    const all = new Set([
      ...this.strings.keys(),
      ...this.hashes.keys(),
      ...this.sets.keys(),
    ]);
    return [...all].filter((k) => re.test(k));
  }

  close(): void {
    this.strings.clear();
    this.hashes.clear();
    this.sets.clear();
  }
}
