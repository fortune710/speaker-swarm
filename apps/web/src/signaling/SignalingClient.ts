import {
  PROTOCOL_VERSION,
  safeParseMessage,
  type AnyMessage,
  type ClientMessage,
  type ServerMessage,
} from "@swarm/core";

type Handler = (msg: ServerMessage | AnyMessage) => void;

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
  private readonly url: string;
  private readonly maxBackoffMs: number;
  private handlers = new Set<Handler>();
  private intentionalClose = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private openPromise: Promise<void> | null = null;
  private openResolve: (() => void) | null = null;
  connected = false;

  constructor(opts: SignalingClientOptions = {}) {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    this.url = opts.url ?? `${proto}//${location.host}/ws`;
    this.maxBackoffMs = opts.maxBackoffMs ?? 8000;
  }

  connect(): Promise<void> {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return this.openPromise ?? Promise.resolve();
    }
    this.intentionalClose = false;
    this.openPromise = new Promise((resolve) => {
      this.openResolve = resolve;
    });
    this.ws = new WebSocket(this.url);
    this.ws.addEventListener("open", () => {
      this.connected = true;
      this.attempt = 0;
      this.openResolve?.();
      this.openResolve = null;
    });
    this.ws.addEventListener("message", (ev) => {
      try {
        const raw = JSON.parse(String(ev.data));
        const parsed = safeParseMessage(raw);
        if (!parsed.success) return;
        for (const h of this.handlers) h(parsed.data);
      } catch {
        // ignore
      }
    });
    this.ws.addEventListener("close", () => {
      this.connected = false;
      if (!this.intentionalClose) this.scheduleReconnect();
    });
    this.ws.addEventListener("error", () => {
      // close handler will reconnect
    });
    return this.openPromise;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = Math.min(this.maxBackoffMs, 250 * 2 ** this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  onMessage(handler: Handler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  send(msg: OutboundMessage): void {
    const payload = { v: PROTOCOL_VERSION, ...msg };
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket not connected");
    }
    this.ws.send(JSON.stringify(payload));
  }

  async sendWhenOpen(msg: OutboundMessage): Promise<void> {
    await this.connect();
    this.send(msg);
  }

  close(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
  }
}

let singleton: SignalingClient | null = null;

export function getSignalingClient(): SignalingClient {
  if (!singleton) singleton = new SignalingClient();
  return singleton;
}
