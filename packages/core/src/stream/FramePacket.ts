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

export class FramePacketError extends Error {}

export function encodeFramePacket(_p: FramePacket): Uint8Array {
  throw new Error("not implemented");
}

export function decodeFramePacket(_bytes: Uint8Array): FramePacket {
  throw new Error("not implemented");
}
