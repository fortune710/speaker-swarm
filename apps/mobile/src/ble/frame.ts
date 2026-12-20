/** Bluetooth link framing (ADR 0005): `[type u8][len u32 big-endian][payload]`. */
export const FRAME_TEXT = 0;
export const FRAME_BINARY = 1;
export const FRAME_MAX_PAYLOAD = 65_536;
const HEADER = 5;

export interface Frame {
  type: typeof FRAME_TEXT | typeof FRAME_BINARY;
  payload: Uint8Array;
}

export function encodeFrame(type: Frame["type"], payload: Uint8Array): Uint8Array {
  if (payload.length > FRAME_MAX_PAYLOAD) throw new Error("frame payload too large");
  const out = new Uint8Array(HEADER + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, payload.length, false);
  out.set(payload, HEADER);
  return out;
}

/**
 * Reassembles frames from chunks of any size (chunk boundaries mean nothing, even inside the header).
 * A malformed stream throws and the decoder stays failed: the link must be closed, not resynchronised.
 */
export class FrameDecoder {
  private buf = new Uint8Array(0);
  private failed: Error | null = null;

  push(chunk: Uint8Array): Frame[] {
    if (this.failed) throw this.failed;
    if (chunk.length > 0) {
      const next = new Uint8Array(this.buf.length + chunk.length);
      next.set(this.buf);
      next.set(chunk, this.buf.length);
      this.buf = next;
    }
    const out: Frame[] = [];
    try {
      for (;;) {
        if (this.buf.length < HEADER) break;
        const type = this.buf[0]!;
        if (type !== FRAME_TEXT && type !== FRAME_BINARY) throw new Error(`unknown frame type ${type}`);
        const len = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength).getUint32(1, false);
        if (len > FRAME_MAX_PAYLOAD) throw new Error("frame length too large");
        if (this.buf.length < HEADER + len) break;
        out.push({ type, payload: this.buf.slice(HEADER, HEADER + len) });
        this.buf = this.buf.slice(HEADER + len);
      }
    } catch (e) {
      this.failed = e instanceof Error ? e : new Error(String(e));
      throw this.failed;
    }
    return out;
  }
}
