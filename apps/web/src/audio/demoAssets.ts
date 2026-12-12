/**
 * Procedurally synthesized royalty-free demo / soundboard assets (DEF-212/213).
 * License: original CC0-equivalent synthesized tones — see assets/LICENSES.md.
 */

export type DemoId = "flying_bee" | "rolling_thunder" | "ping_pong";
export type SoundboardId =
  | "click"
  | "whoosh"
  | "pop"
  | "bell"
  | "thump"
  | "sparkle";

function writeWavPcm16(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataLength, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(off, (s * 0x7fff) | 0, true);
    off += 2;
  }
  return buffer;
}

function synthBee(sampleRate = 44100, durationSec = 2): Float32Array {
  const n = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const buzz = Math.sin(2 * Math.PI * (180 + 40 * Math.sin(2 * Math.PI * 12 * t)) * t);
    const wing = Math.sin(2 * Math.PI * 220 * t) * 0.3;
    out[i] = (buzz * 0.45 + wing) * Math.min(1, t * 4) * Math.min(1, (durationSec - t) * 4);
  }
  return out;
}

function synthThunder(sampleRate = 44100, durationSec = 3): Float32Array {
  const n = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(n);
  let noise = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    noise = noise * 0.98 + (Math.random() * 2 - 1) * 0.02;
    const boom = Math.sin(2 * Math.PI * 45 * t) * Math.exp(-t * 1.2);
    const crack = noise * Math.exp(-t * 2.5);
    out[i] = boom * 0.7 + crack * 0.5;
  }
  return out;
}

function synthPing(sampleRate = 44100): Float32Array {
  const n = Math.floor(sampleRate * 0.25);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    out[i] = Math.sin(2 * Math.PI * 980 * t) * Math.exp(-t * 18);
  }
  return out;
}

function shortTone(
  freq: number,
  durationSec: number,
  sampleRate = 44100,
  type: "sin" | "noise" | "fm" = "sin",
): Float32Array {
  const n = Math.floor(sampleRate * durationSec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const env = Math.min(1, t * 40) * Math.exp(-t * (8 / durationSec));
    if (type === "noise") out[i] = (Math.random() * 2 - 1) * env * 0.5;
    else if (type === "fm") {
      out[i] =
        Math.sin(2 * Math.PI * freq * t + Math.sin(2 * Math.PI * freq * 2 * t) * 2) * env * 0.5;
    } else out[i] = Math.sin(2 * Math.PI * freq * t) * env * 0.6;
  }
  return out;
}

const SOUNDBOARD: Record<SoundboardId, () => Float32Array> = {
  click: () => shortTone(1200, 0.08, 44100, "noise"),
  whoosh: () => shortTone(400, 0.35, 44100, "fm"),
  pop: () => shortTone(600, 0.12),
  bell: () => shortTone(880, 0.5),
  thump: () => shortTone(80, 0.3),
  sparkle: () => shortTone(1600, 0.4, 44100, "fm"),
};

export function buildDemoWav(demoId: DemoId): { buffer: ArrayBuffer; mime: string; name: string } {
  const sr = 44100;
  const samples =
    demoId === "flying_bee"
      ? synthBee(sr)
      : demoId === "rolling_thunder"
        ? synthThunder(sr)
        : synthPing(sr);
  return {
    buffer: writeWavPcm16(samples, sr),
    mime: "audio/wav",
    name: `${demoId}.wav`,
  };
}

export function buildSoundboardWav(
  id: SoundboardId,
): { buffer: ArrayBuffer; mime: string; name: string } {
  return {
    buffer: writeWavPcm16(SOUNDBOARD[id](), 44100),
    mime: "audio/wav",
    name: `${id}.wav`,
  };
}

export const SOUNDBOARD_IDS: SoundboardId[] = [
  "click",
  "whoosh",
  "pop",
  "bell",
  "thump",
  "sparkle",
];
