import { gateFromState, type DeviceStateEntry } from "@swarm/core";

export type SetOutputMix = (id: string, gain: number, low?: number, high?: number) => Promise<void>;

interface Mix {
  gain: number;
  low?: number;
  high?: number;
}

/** Changes smaller than this are not worth an IPC call (frames arrive ~30 times a second). */
const EPSILON = 0.005;

/**
 * Keeps the Bluetooth speakers this desktop app plays to in step with the room: the host's
 * mute / solo / level gate and the surround engine's gains (including Smart Zone Split's bass
 * and treble bands). Browser nodes do this themselves; native speakers have no browser, so the
 * host window forwards the same numbers to the output engine.
 *
 * A speaker is the room node `ep:<endpointId>`.
 */
export class NativeMixSync {
  private devices: readonly DeviceStateEntry[] = [];
  private frame = new Map<string, { gain: number; low?: number; high?: number }>();
  private sent = new Map<string, Mix>();

  constructor(
    private readonly set: SetOutputMix,
    private readonly owned: () => readonly string[],
    private readonly now: () => number = () => Date.now(),
  ) {}

  onDeviceState(devices: readonly DeviceStateEntry[]): void {
    this.devices = devices;
    this.push();
  }

  onSpatialFrame(
    mixes: Array<{ nodeId: string; gain: number; lowGain?: number; highGain?: number }>,
  ): void {
    for (const m of mixes) {
      if (!m.nodeId.startsWith("ep:")) continue;
      this.frame.set(m.nodeId, { gain: m.gain, low: m.lowGain, high: m.highGain });
    }
    this.push();
  }

  /** Forget everything (room left, outputs stopped): the next update is sent in full. */
  reset(): void {
    this.devices = [];
    this.frame.clear();
    this.sent.clear();
  }

  private push(): void {
    for (const id of this.owned()) {
      const nodeId = `ep:${id}`;
      const gate = this.devices.length > 0 ? gateFromState(nodeId, this.devices) : 1;
      const f = this.frame.get(nodeId);
      const banded = f !== undefined && (f.low !== undefined || f.high !== undefined);
      // Band gains are absolute; otherwise the spatial gain is the broadband level.
      const next: Mix = banded
        ? { gain: gate, low: f.low, high: f.high }
        : { gain: gate * (f?.gain ?? 1) };
      if (!changed(this.sent.get(id), next)) continue;
      this.sent.set(id, next);
      // The speaker may have just unplugged; the output engine reports that on its own channel.
      void this.set(id, next.gain, next.low, next.high).catch(() => undefined);
    }
  }
}

function changed(prev: Mix | undefined, next: Mix): boolean {
  if (!prev) return true;
  if ((prev.low === undefined) !== (next.low === undefined)) return true;
  if ((prev.high === undefined) !== (next.high === undefined)) return true;
  const far = (a: number | undefined, b: number | undefined) => Math.abs((a ?? 0) - (b ?? 0)) >= EPSILON;
  return far(prev.gain, next.gain) || far(prev.low, next.low) || far(prev.high, next.high);
}
