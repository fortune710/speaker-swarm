/** Wire format for live audio frames (DEF-221). Little-endian, 26-byte header. */
export interface FramePacket {
  /** u32, wraps at 2^32. */
  seq: number;
  /** Host clock (ms) at the first sample of this frame. */
  captureHostMs: number;
  /** Host sample index of the first sample (48 kHz domain). */
  sampleIndex: number;
  /** DTX / host-paused marker: no payload, decodes to silence. */
  silence: boolean;
  payload: Uint8Array;
}

export const FRAME_MAGIC = 0x5753; // "SW"
export const FRAME_VERSION = 1;
export const FRAME_HEADER_BYTES = 26;
const FLAG_SILENCE = 1;
const MAX_PAYLOAD = 0xffff;

export class FramePacketError extends Error {}

export function encodeFramePacket(p: FramePacket): Uint8Array {
  if (p.payload.length > MAX_PAYLOAD) {
    throw new FramePacketError(`payload too large: ${p.payload.length}`);
  }
  const out = new Uint8Array(FRAME_HEADER_BYTES + p.payload.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, FRAME_MAGIC, true);
  v.setUint8(2, FRAME_VERSION);
  v.setUint8(3, p.silence ? FLAG_SILENCE : 0);
  v.setUint32(4, p.seq >>> 0, true);
  v.setFloat64(8, p.captureHostMs, true);
  v.setFloat64(16, p.sampleIndex, true);
  v.setUint16(24, p.payload.length, true);
  out.set(p.payload, FRAME_HEADER_BYTES);
  return out;
}

/** Throws FramePacketError (never anything else) on malformed input. */
export function decodeFramePacket(bytes: Uint8Array): FramePacket {
  if (bytes.length < FRAME_HEADER_BYTES) throw new FramePacketError("truncated header");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint16(0, true) !== FRAME_MAGIC) throw new FramePacketError("bad magic");
  if (v.getUint8(2) !== FRAME_VERSION) throw new FramePacketError("unsupported version");
  const flags = v.getUint8(3);
  const len = v.getUint16(24, true);
  if (bytes.length !== FRAME_HEADER_BYTES + len) {
    throw new FramePacketError("payload length mismatch");
  }
  const captureHostMs = v.getFloat64(8, true);
  const sampleIndex = v.getFloat64(16, true);
  if (!Number.isFinite(captureHostMs) || !Number.isFinite(sampleIndex)) {
    throw new FramePacketError("non-finite timestamp");
  }
  return {
    seq: v.getUint32(4, true),
    captureHostMs,
    sampleIndex,
    silence: (flags & FLAG_SILENCE) !== 0,
    payload: bytes.slice(FRAME_HEADER_BYTES),
  };
}
