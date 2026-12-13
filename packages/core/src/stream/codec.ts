/** Decoder abstraction so Opus (stateful PLC) and the PCM test codec share the buffer. */
export interface FrameDecoder {
  decode(payload: Uint8Array): Float32Array;
  /** Synthesise one frame for a missing packet. */
  conceal(): Float32Array;
  /** Drop state after a discontinuity (resync). */
  reset(): void;
}

export function encodePcmPayload(_samples: Float32Array): Uint8Array {
  throw new Error("not implemented");
}

/** Raw interleaved f32le. Concealment repeats the last frame, halving each time. */
export class PcmDecoder implements FrameDecoder {
  constructor(readonly frameSamples: number) {}
  decode(_payload: Uint8Array): Float32Array {
    throw new Error("not implemented");
  }
  conceal(): Float32Array {
    throw new Error("not implemented");
  }
  reset(): void {
    throw new Error("not implemented");
  }
}
