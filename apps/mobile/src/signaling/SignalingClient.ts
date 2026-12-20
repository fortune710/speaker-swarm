import {
  PROTOCOL_VERSION,
  safeParseMessage,
  type AnyMessage,
  type ClientMessage,
  type ServerMessage,
} from "@swarm/core/protocol";

import type { NetworkGuard } from "../lan/networkGuard";

type Handler = (msg: ServerMessage | AnyMessage) => void;
type ConnectionHandler = (connected: boolean) => void;
type BinaryHandler = (data: ArrayBuffer) => void;

/** Distributive omit so discriminated unions stay narrowable for send(). */
type OutboundMessage = ClientMessage extends infer M
  ? M extends ClientMessage
    ? Omit<M, "v"> & { v?: typeof PROTOCOL_VERSION }
    : never
  : never;

/** The slice of WebSocket that SignalingClient uses, so another transport (Bluetooth) can stand in. */
export interface SocketLike {
  readyState: number;
  binaryType: string;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((ev: { data: string | ArrayBuffer }) => void) | null;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(): void;
}

export interface SignalingClientOptions {
  /** Opens the socket for a URL. Defaults to a WebSocket; a `ble://` URL needs the Bluetooth one. */
  socketFactory?: (url: string) => SocketLike;
  url?: string;
  maxBackoffMs?: number;
  /** After this many failed attempts the pending initial connect() rejects. Recovery of an established session retries indefinitely. */
  maxConnectAttempts?: number;
  /** Local-only mode: every URL is checked before a socket is opened. */
  guard?: NetworkGuard;
  /** Runs before each socket opens, e.g. to pin a LAN relay's certificate. A rejection fails the connect. */
  prepare?: (url: string) => Promise<void>;
}

/**
 * Typed WebSocket wrapper with exponential-backoff reconnect.
 * Mirrors apps/web/src/signaling/SignalingClient.ts, minus browser-only bits
 * (location-derived URL). Binary live-stream frames use `onBinary` / `sendBinary`.
 */
export class SignalingClient {
  private ws: SocketLike | null = null;
  private socketFactory: (url: string) => SocketLike;
  private url: string | undefined;
  private readonly maxBackoffMs: number;
  private readonly maxConnectAttempts: number;
  private guard: NetworkGuard | undefined;
  private prepare: ((url: string) => Promise<void>) | undefined;
  private opening = false;
  private handlers = new Set<Handler>();
  private connectionHandlers = new Set<ConnectionHandler>();
  private binaryHandlers = new Set<BinaryHandler>();
  private intentionalClose = false;
  private attempt = 0;
  /** True once a socket has opened since connect(); an established session never gives up. */
  private established = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private waiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
  connected = false;

  constructor(opts: SignalingClientOptions = {}) {
    this.url = opts.url;
    this.maxBackoffMs = opts.maxBackoffMs ?? 8000;
    this.maxConnectAttempts = opts.maxConnectAttempts ?? 4;
    this.guard = opts.guard;
    this.prepare = opts.prepare;
    this.socketFactory = opts.socketFactory ?? ((u) => new WebSocket(u) as unknown as SocketLike);
  }

  /** Use another transport (for example Bluetooth) for the next socket. Null restores the WebSocket. */
  setSocketFactory(f: ((url: string) => SocketLike) | null): void {
    this.socketFactory = f ?? ((u) => new WebSocket(u) as unknown as SocketLike);
  }

  /** Switch local-only mode on or off for the next connection. */
  setGuard(guard: NetworkGuard | undefined): void {
    this.guard = guard;
  }

  /** Set (or clear) the hook that runs before each socket opens. */
  setPrepare(prepare: ((url: string) => Promise<void>) | undefined): void {
    this.prepare = prepare;
  }

  getUrl(): string | undefined {
    return this.url;
  }

  /** Point at a different server (cloud vs. LAN relay). Drops the current socket. */
  setUrl(url: string): void {
    if (url === this.url) return;
    this.close();
    this.url = url;
  }

  connect(): Promise<void> {
    if (!this.url) return Promise.reject(new Error("No signaling server configured"));
    if (this.connected) return Promise.resolve();

    const pending = new Promise<void>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
    if (!this.ws && !this.opening) {
      // A backoff retry may be pending; this manual attempt replaces it.
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.intentionalClose = false;
      this.attempt = 0;
      this.established = false;
      this.openSocket();
    }
    return pending;
  }

  private settle(ok: boolean, err?: Error): void {
    const waiters = this.waiters.splice(0, this.waiters.length);
    for (const w of waiters) {
      if (ok) w.resolve();
      else w.reject(err ?? new Error("WebSocket connection failed"));
    }
  }

  private openSocket(): void {
    const url = this.url;
    if (!url) return;
    try {
      this.guard?.checkUrl(url);
    } catch (e) {
      this.settle(false, e instanceof Error ? e : new Error(String(e)));
      return;
    }
    if (!this.prepare) {
      this.openChecked(url);
      return;
    }
    this.opening = true;
    this.prepare(url).then(
      () => {
        this.opening = false;
        if (!this.intentionalClose && this.url === url) this.openChecked(url);
      },
      (e: unknown) => {
        this.opening = false;
        this.settle(false, e instanceof Error ? e : new Error(String(e)));
      },
    );
  }

  private openChecked(url: string): void {
    const ws = this.socketFactory(url);
    // Frames must arrive as ArrayBuffers; the React Native default would hand back Blobs.
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.established = true;
      this.attempt = 0;
      this.settle(true);
      for (const h of this.connectionHandlers) h(true);
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") {
        for (const h of [...this.binaryHandlers]) {
          try {
            h(ev.data as ArrayBuffer);
          } catch {
            // one bad frame handler must not starve the others
          }
        }
        return;
      }
      try {
        const parsed = safeParseMessage(JSON.parse(ev.data));
        if (!parsed.success) return;
        for (const h of this.handlers) h(parsed.data);
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return; // a newer socket replaced this one
      this.ws = null;
      const wasConnected = this.connected;
      this.connected = false;
      if (wasConnected) for (const h of this.connectionHandlers) h(false);

      if (this.intentionalClose) {
        this.settle(false, new Error("WebSocket closed"));
        return;
      }
      // attempt counts retries only; the initial socket is one more.
      if (!this.established && this.attempt + 1 >= this.maxConnectAttempts) {
        this.settle(false, new Error("Signaling server unreachable"));
        return;
      }
      this.scheduleReconnect();
    };

    // onclose drives reconnect and failure.
    ws.onerror = () => {};
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = Math.min(this.maxBackoffMs, 250 * 2 ** this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.intentionalClose) this.openSocket();
    }, delay);
  }

  onMessage(handler: Handler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onConnection(handler: ConnectionHandler): () => void {
    this.connectionHandlers.add(handler);
    return () => this.connectionHandlers.delete(handler);
  }

  /** Binary audio frames (live stream). Dropped, not queued, if the socket is not open. */
  onBinary(handler: BinaryHandler): () => void {
    this.binaryHandlers.add(handler);
    return () => this.binaryHandlers.delete(handler);
  }

  /** Returns false (and sends nothing) when the socket is not open. */
  sendBinary(data: Uint8Array): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(data);
    return true;
  }

  send(msg: OutboundMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket not connected");
    }
    this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...msg }));
  }

  /**
   * Replace the socket now. Used when the connection has gone silent: the old
   * socket may never report closed, so it is abandoned rather than waited for.
   */
  forceReconnect(): void {
    if (!this.url || this.intentionalClose) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const old = this.ws;
    this.ws = null;
    if (this.connected) {
      this.connected = false;
      for (const h of this.connectionHandlers) h(false);
    }
    try {
      old?.close();
    } catch {
      // already gone
    }
    this.attempt = 0;
    this.openSocket();
  }

  close(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (this.connected) {
      this.connected = false;
      for (const h of this.connectionHandlers) h(false);
    }
    ws?.close();
    this.settle(false, new Error("WebSocket closed"));
  }
}
