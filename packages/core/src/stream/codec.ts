/** Decoder abstraction so Opus (stateful PLC) and the PCM test codec share the buffer. */
export interface FrameDecoder {
  decode(payload: Uint8Array): Float32Array;
  /** Synthesise one frame for a missing packet. */
  conceal(): Float32Array;
  /** Drop state after a discontinuity (resync). */
  reset(): void;
}

export function encodePcmPayload(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 4);
  const v = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) v.setFloat32(i * 4, samples[i]!, true);
  return out;
}

/** Raw interleaved f32le. Concealment repeats the last frame, halving each time. */
export class PcmDecoder implements FrameDecoder {
  private last: Float32Array | null = null;
  private gain = 1;

  constructor(readonly frameSamples: number) {}

  decode(payload: Uint8Array): Float32Array {
    if (payload.length !== this.frameSamples * 4) {
      throw new Error(`pcm payload is ${payload.length} bytes, expected ${this.frameSamples * 4}`);
    }
    const v = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const out = new Float32Array(this.frameSamples);
    for (let i = 0; i < out.length; i++) out[i] = v.getFloat32(i * 4, true);
    this.last = out;
    this.gain = 1;
    return out;
  }

  conceal(): Float32Array {
    const out = new Float32Array(this.frameSamples);
    if (!this.last) return out;
    this.gain *= 0.5;
    for (let i = 0; i < out.length; i++) out[i] = this.last[i]! * this.gain;
    return out;
  }

  reset(): void {
    this.last = null;
    this.gain = 1;
  }
}

/** 16-bit PCM: half the bandwidth of f32, used when WebCodecs Opus is unavailable. */
export function encodePcm16Payload(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const x = Number.isFinite(samples[i]!) ? samples[i]! : 0;
    v.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(x * 32768))), true);
  }
  return out;
}

export class Pcm16Decoder implements FrameDecoder {
  private last: Float32Array | null = null;
  private gain = 1;

  constructor(readonly frameSamples: number) {}

  decode(payload: Uint8Array): Float32Array {
    if (payload.length !== this.frameSamples * 2) {
      throw new Error(`pcm16 payload is ${payload.length} bytes, expected ${this.frameSamples * 2}`);
    }
    const v = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const out = new Float32Array(this.frameSamples);
    for (let i = 0; i < out.length; i++) out[i] = v.getInt16(i * 2, true) / 32768;
    this.last = out;
    this.gain = 1;
    return out;
  }

  conceal(): Float32Array {
    const out = new Float32Array(this.frameSamples);
    if (!this.last) return out;
    this.gain *= 0.5;
    for (let i = 0; i < out.length; i++) out[i] = this.last[i]! * this.gain;
    return out;
  }

  reset(): void {
    this.last = null;
    this.gain = 1;
  }
}
