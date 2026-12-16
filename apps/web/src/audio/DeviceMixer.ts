/** Web Audio reads lowpass/highpass Q in dB; a Butterworth section is 1/sqrt(2) linear. */
const BUTTERWORTH_Q_DB = 20 * Math.log10(Math.SQRT1_2);
/** Gate changes ramp over this long, so muting never clicks. */
const GATE_RAMP_S = 0.02;
const BAND_RAMP_S = 0.05;

/**
 * Per-device strip after the spatial gain: an optional bass / mid-high split (Smart Zone Split)
 * followed by the host's gate (mute, solo, level match).
 *
 *   input ──────────────────────────────▶ output(gate)         (split off: a straight wire)
 *   input ─▶ LP ─▶ LP ─▶ lowGain ─┐
 *   input ─▶ HP ─▶ HP ─▶ highGain ┴────▶ output(gate)           (split on: LR4, sums flat)
 *
 * Filters are built the first time a split is needed and then reused.
 */
export class DeviceMixer {
  readonly input: GainNode;
  readonly output: GainNode;
  private splitHz: number;
  private nodes: {
    lows: BiquadFilterNode[];
    highs: BiquadFilterNode[];
    lowGain: GainNode;
    highGain: GainNode;
  } | null = null;
  private engaged = false;

  constructor(
    private readonly ctx: BaseAudioContext,
    splitHz: number,
  ) {
    this.splitHz = splitHz;
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.input.connect(this.output);
  }

  get splitActive(): boolean {
    return this.engaged;
  }

  /** The host's gate for this device: 0 when muted, else its level-match gain. */
  setGate(gain: number): void {
    ramp(this.output.gain, Math.max(0, Math.min(1, gain)), this.ctx.currentTime, GATE_RAMP_S);
  }

  /** `undefined` (or both 1) means no split: the signal passes straight through. */
  setBands(low: number | undefined, high: number | undefined): void {
    const l = low ?? 1;
    const h = high ?? 1;
    if (l >= 1 && h >= 1) {
      this.disengage();
      return;
    }
    const n = this.build();
    this.engage(n);
    const now = this.ctx.currentTime;
    ramp(n.lowGain.gain, l, now, BAND_RAMP_S);
    ramp(n.highGain.gain, h, now, BAND_RAMP_S);
  }

  setSplitFrequency(hz: number): void {
    this.splitHz = hz;
    if (!this.nodes) return;
    for (const f of [...this.nodes.lows, ...this.nodes.highs]) f.frequency.value = hz;
  }

  private build() {
    if (this.nodes) return this.nodes;
    const mk = (type: "lowpass" | "highpass") => {
      const f = this.ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = this.splitHz;
      f.Q.value = BUTTERWORTH_Q_DB;
      return f;
    };
    const lows = [mk("lowpass"), mk("lowpass")];
    const highs = [mk("highpass"), mk("highpass")];
    lows[0]!.connect(lows[1]!);
    highs[0]!.connect(highs[1]!);
    const lowGain = this.ctx.createGain();
    const highGain = this.ctx.createGain();
    lows[1]!.connect(lowGain);
    highs[1]!.connect(highGain);
    this.nodes = { lows, highs, lowGain, highGain };
    return this.nodes;
  }

  private engage(n: NonNullable<DeviceMixer["nodes"]>): void {
    if (this.engaged) return;
    this.input.disconnect(this.output);
    this.input.connect(n.lows[0]!);
    this.input.connect(n.highs[0]!);
    n.lowGain.connect(this.output);
    n.highGain.connect(this.output);
    this.engaged = true;
  }

  private disengage(): void {
    if (!this.engaged || !this.nodes) return;
    const n = this.nodes;
    this.input.disconnect(n.lows[0]!);
    this.input.disconnect(n.highs[0]!);
    n.lowGain.disconnect(this.output);
    n.highGain.disconnect(this.output);
    this.input.connect(this.output);
    this.engaged = false;
  }
}

function ramp(param: AudioParam, to: number, now: number, seconds: number): void {
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(to, now + seconds);
}
