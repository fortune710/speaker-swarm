/** Posts interleaved stereo chunks of its input (a captured MediaStream) plus a peak level. */
declare const currentTime: number;
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}

const CHUNK = 960;

class CaptureTap extends AudioWorkletProcessor {
  private buf = new Float32Array(CHUNK * 2);
  private n = 0;
  private startedAt = 0;

  process(inputs: Float32Array[][]): boolean {
    const inp = inputs[0];
    const l = inp?.[0];
    if (!l) return true;
    const r = inp[1] ?? l;
    for (let i = 0; i < l.length; i++) {
      if (this.n === 0) this.startedAt = currentTime + i / 48000;
      this.buf[this.n * 2] = l[i]!;
      this.buf[this.n * 2 + 1] = r[i]!;
      if (++this.n === CHUNK) {
        const out = this.buf;
        this.buf = new Float32Array(CHUNK * 2);
        this.n = 0;
        this.port.postMessage({ samples: out, contextTime: this.startedAt }, [out.buffer]);
      }
    }
    return true;
  }
}

registerProcessor("capture-tap", CaptureTap);
