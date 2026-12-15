// RED STUB: real implementation lands in the green commit.
export class DeviceMixer {
  readonly input: AudioNode;
  readonly output: AudioNode;
  splitActive = false;
  constructor(ctx: BaseAudioContext, _splitHz: number) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
  }
  setGate(_gain: number): void {}
  setBands(_low: number | undefined, _high: number | undefined): void {}
  setSplitFrequency(_hz: number): void {}
}
