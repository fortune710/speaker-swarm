import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from "@swarm/core/protocol";

import type { SocketLike } from "../signaling/SignalingClient";
import { encodeFrame, FrameDecoder, FRAME_BINARY, FRAME_TEXT } from "./frame";

/** The native Bluetooth link, as the socket needs it (the native module or a fake). */
export interface BleLinkPort {
  /** Find the Bluetooth-mode room with this code, connect and open its data channel. */
  open(code: string): void;
  /** One whole encoded frame; the native side splits it across the link's MTU. */
  write(bytes: Uint8Array): void;
  close(): void;
  onOpen(l: () => void): () => void;
  onData(l: (chunk: Uint8Array) => void): () => void;
  onClose(l: (reason?: string) => void): () => void;
}

/** `ble://ABCD` is the address of a Bluetooth-mode room; returns the upper-cased code, or null. */
export function parseBleUrl(url: string): string | null {
  const m = /^ble:\/\/([^/?#]+)$/i.exec(url);
  if (!m) return null;
  const code = m[1]!.toUpperCase();
  if (code.length !== ROOM_CODE_LENGTH || ![...code].every((c) => ROOM_CODE_ALPHABET.includes(c))) return null;
  return code;
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** A WebSocket-shaped socket over the Bluetooth link, so SignalingClient is unchanged. */
export class BleSocket implements SocketLike {
  readyState = CONNECTING;
  binaryType = "arraybuffer";
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: string | ArrayBuffer }) => void) | null = null;

  private readonly decoder = new FrameDecoder();
  private offs: Array<() => void> = [];

  constructor(url: string, private readonly link: BleLinkPort) {
    const code = parseBleUrl(url);
    this.offs.push(
      link.onOpen(() => {
        if (this.readyState !== CONNECTING) return;
        this.readyState = OPEN;
        this.onopen?.();
      }),
      link.onData((chunk) => this.receive(chunk)),
      link.onClose(() => this.finish(false)),
    );
    if (!code) {
      queueMicrotask(() => this.finish(false));
      return;
    }
    link.open(code);
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.readyState !== OPEN) throw new Error("Bluetooth link not open");
    if (typeof data === "string") {
      this.link.write(encodeFrame(FRAME_TEXT, enc.encode(data)));
      return;
    }
    const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    this.link.write(encodeFrame(FRAME_BINARY, bytes));
  }

  close(): void {
    this.finish(true);
  }

  private receive(chunk: Uint8Array): void {
    if (this.readyState === CLOSED) return;
    try {
      for (const f of this.decoder.push(chunk)) {
        if (f.type === FRAME_TEXT) this.onmessage?.({ data: dec.decode(f.payload) });
        else this.onmessage?.({ data: f.payload.buffer.slice(f.payload.byteOffset, f.payload.byteOffset + f.payload.byteLength) as ArrayBuffer });
      }
    } catch {
      this.finish(true); // a malformed stream cannot be resynchronised
    }
  }

  private finish(closeLink: boolean): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    for (const off of this.offs.splice(0)) off();
    if (closeLink) this.link.close();
    this.onclose?.();
  }
}
