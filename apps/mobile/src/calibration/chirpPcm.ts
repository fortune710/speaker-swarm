/** Mono float samples to interleaved little-endian PCM16 stereo (what the native player takes). */
export function monoToPcm16Stereo(mono: Float32Array): Uint8Array {
  const out = new Uint8Array(mono.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < mono.length; i++) {
    const s = Math.max(-1, Math.min(1, mono[i]!));
    const v = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    view.setInt16(i * 4, v, true);
    view.setInt16(i * 4 + 2, v, true);
  }
  return out;
}
