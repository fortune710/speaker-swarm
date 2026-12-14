import {
  PROTOCOL_VERSION,
  safeParseMessage,
  type AnyMessage,
  type ClientMessage,
  type ServerMessage,
} from "@swarm/core";

type Handler = (msg: ServerMessage | AnyMessage) => void;
type ConnectionHandler = (connected: boolean) => void;
type BinaryHandler = (data: ArrayBuffer) => void;

/** Distributive omit so discriminated unions stay narrowable for send(). */
type OutboundMessage = ClientMessage extends infer M
  ? M extends ClientMessage
    ? Omit<M, "v"> & { v?: typeof PROTOCOL_VERSION }
    : never
  : never;

export interface SignalingClientOptions {
  url?: string;
  maxBackoffMs?: number;
}

/**
 * Typed WebSocket wrapper with exponential backoff reconnect.
 */
export class SignalingClient {
  private ws: WebSocket | null = null;
  private url: string;
  private readonly maxBackoffMs: number;
  private handlers = new Set<Handler>();
  private connectionHandlers = new Set<ConnectionHandler>();
  private binaryHandlers = new Set<BinaryHandler>();
  private intentionalClose = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private openPromise: Promise<void> | null = null;
  private openWaiters: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
  }> = [];
  connected = false;
  /** A resume `room.join` was sent and has not been answered yet. */
  private resumeInFlight = false;

  constructor(opts: SignalingClientOptions = {}) {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    this.url = opts.url ?? `${proto}//${location.host}/ws`;
    this.maxBackoffMs = opts.maxBackoffMs ?? 8000;
  }

  connect(): Promise<void> {
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return this.openPromise ?? Promise.resolve();
    }
    this.intentionalClose = false;
    this.openPromise = new Promise((resolve, reject) => {
      this.openWaiters.push({ resolve, reject });
    });
    this.openSocket();
    return this.openPromise;
  }

  private settleOpen(ok: boolean, err?: Error): void {
    const waiters = this.openWaiters.splice(0, this.openWaiters.length);
    for (const w of waiters) {
      if (ok) w.resolve();
      else w.reject(err ?? new Error("WebSocket connection failed"));
    }
    if (ok) this.openPromise = Promise.resolve();
  }

  private openSocket(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    // A retired socket (replaced by setUrl/close) may still fire late events.
    // Only the current socket may touch connection state or schedule retries.
    const current = () => this.ws === ws;
    ws.addEventListener("open", () => {
      if (!current()) return;
      this.connected = true;
      this.attempt = 0;
      this.settleOpen(true);
      for (const h of this.connectionHandlers) h(true);
    });
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (ev) => {
      if (!current()) return;
      if (typeof ev.data !== "string") {
        for (const h of this.binaryHandlers) h(ev.data as ArrayBuffer);
        return;
      }
      try {
        const raw = JSON.parse(String(ev.data));
        const parsed = safeParseMessage(raw);
        if (!parsed.success) return;
        const t = (parsed.data as { type?: string }).type;
        if (t === "room.joined" || t === "error" || t === "room.closed") {
          this.resumeInFlight = false;
        }
        for (const h of this.handlers) h(parsed.data);
      } catch {
        // ignore
      }
    });
    ws.addEventListener("close", () => {
      if (!current()) return;
      const wasConnected = this.connected;
      this.connected = false;
      this.resumeInFlight = false;
      for (const h of this.connectionHandlers) h(false);
      if (!this.intentionalClose) {
        if (!wasConnected && this.openWaiters.length > 0 && this.attempt >= 5) {
          this.settleOpen(false, new Error("WebSocket unreachable"));
          return;
        }
        this.scheduleReconnect();
      } else if (this.openWaiters.length > 0) {
        this.settleOpen(false, new Error("WebSocket closed"));
      }
    });
    ws.addEventListener("error", () => {
      // close handler drives reconnect / failure
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = Math.min(this.maxBackoffMs, 250 * 2 ** this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // Keep existing openWaiters across retries
      this.openSocket();
    }, delay);
  }

  /** Point at a different server (cloud vs the LAN relay). Drops the current socket. */
  setUrl(url: string): void {
    if (url === this.url) return;
    this.close();
    this.url = url;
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

  sendBinary(data: Uint8Array): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(data);
    return true;
  }

  send(msg: OutboundMessage): void {
    const payload = { v: PROTOCOL_VERSION, ...msg };
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket not connected");
    }
    this.ws.send(JSON.stringify(payload));
  }

  /**
   * Send a resume `room.join` at most once until it is answered. Both the
   * room hook (on reconnect) and the host page (on load) want to resume; a
   * second request would be rejected by the relay and surface as an error.
   * Returns false when one is already in flight.
   */
  sendResume(msg: OutboundMessage): boolean {
    if (this.resumeInFlight) return false;
    this.send(msg);
    this.resumeInFlight = true;
    return true;
  }

  async sendWhenOpen(msg: OutboundMessage): Promise<void> {
    await this.connect();
    this.send(msg);
  }

  close(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    // Forget the timer, or every later scheduleReconnect() would bail out.
    this.reconnectTimer = null;
    this.resumeInFlight = false; // a reply on the old socket will never come
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    if (this.connected) {
      this.connected = false;
      for (const h of this.connectionHandlers) h(false);
    }
    this.settleOpen(false, new Error("WebSocket closed"));
  }
}

let singleton: SignalingClient | null = null;

export function getSignalingClient(): SignalingClient {
  if (!singleton) singleton = new SignalingClient();
  return singleton;
}
