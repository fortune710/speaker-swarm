import { applyNodeLatency } from "./applyLatency";
import { AssetCache } from "./AssetCache";
import { AudioEngine } from "./AudioEngine";
import { PlaybackEngine } from "./PlaybackEngine";
import { buildSoundboardWav, type SoundboardId, SOUNDBOARD_IDS } from "./demoAssets";
import type { SignalingClient } from "../signaling/SignalingClient";

/**
 * Wires signaling audio messages to Web Audio (DEF-205/207/210/212/213).
 * Handles asset.load, transport.*, latency.state, spatial.frame, throw.state.
 */
export class RoomAudioSession {
  private readonly engine = AudioEngine.get();
  private readonly cache = new AssetCache();
  private readonly playback = new PlaybackEngine(this.engine);
  private readonly throwSources = new Map<
    string,
    { gain: GainNode; source: AudioBufferSourceNode }
  >();
  private soundboard = new Map<string, AudioBuffer>();
  private localNodeId: string | null = null;
  private hostOffsetMs = 0;
  private currentMixGain = 1;

  constructor(private readonly client: SignalingClient) {}

  setLocalNodeId(nodeId: string | null): void {
    this.localNodeId = nodeId;
  }

  setHostOffsetMs(offsetMs: number): void {
    this.hostOffsetMs = offsetMs;
    this.playback.setHostOffsetMs(offsetMs);
  }

  async ensureUnlocked(): Promise<void> {
    await this.engine.unlock();
  }

  async preloadSoundboard(): Promise<void> {
    await this.ensureUnlocked();
    for (const id of SOUNDBOARD_IDS) {
      if (this.soundboard.has(id)) continue;
      const wav = buildSoundboardWav(id as SoundboardId);
      const buffer = await this.engine.ctx.decodeAudioData(wav.buffer.slice(0));
      this.soundboard.set(id, buffer);
    }
  }

  async onAssetLoad(msg: {
    assetId: string;
    url: string;
  }): Promise<void> {
    await this.ensureUnlocked();
    const buffer = await this.cache.load(msg.assetId, msg.url, this.client);
    this.playback.setBuffer(buffer);
  }

  async onTransportPlay(msg: {
    assetId: string;
    hostTimeMs: number;
    positionMs: number;
  }): Promise<void> {
    await this.ensureUnlocked();
    const buffer = this.cache.get(msg.assetId);
    if (!buffer) {
      // Late load if asset.load raced
      return;
    }
    this.playback.setBuffer(buffer);
    await this.playback.play({
      assetId: msg.assetId,
      hostTimeMs: msg.hostTimeMs,
      positionMs: msg.positionMs,
    });
  }

  onTransportPause(msg: { hostTimeMs: number; positionMs: number }): void {
    this.playback.pause(msg.hostTimeMs, msg.positionMs);
  }

  onTransportSeek(msg: { hostTimeMs: number; positionMs: number }): void {
    this.playback.seek(msg.hostTimeMs, msg.positionMs);
  }

  onLatencyState(
    nodes: Array<{
      nodeId: string;
      measuredOutputLatencyMs: number;
      delayTrimMs: number;
    }>,
  ): void {
    if (!this.localNodeId) return;
    const mine = nodes.find((n) => n.nodeId === this.localNodeId);
    applyNodeLatency(this.playback, mine);
  }

  onSpatialFrame(mixes: Array<{ nodeId: string; gain: number; playbackRate?: number }>): void {
    if (!this.localNodeId) return;
    const mine = mixes.find((m) => m.nodeId === this.localNodeId);
    if (!mine) return;
    const now = this.engine.ctx.currentTime;
    this.engine.gain.gain.cancelScheduledValues(now);
    this.engine.gain.gain.setValueAtTime(this.currentMixGain, now);
    this.engine.gain.gain.linearRampToValueAtTime(mine.gain, now + 0.05);
    this.currentMixGain = mine.gain;
  }

  async onThrowState(msg: {
    throwId: string;
    soundId: string;
    energy: number;
    alive: boolean;
    mixesGain?: number;
  }): Promise<void> {
    if (!msg.alive) {
      this.stopThrow(msg.throwId);
      return;
    }
    if (this.throwSources.has(msg.throwId)) {
      const existing = this.throwSources.get(msg.throwId)!;
      const now = this.engine.ctx.currentTime;
      existing.gain.gain.cancelScheduledValues(now);
      existing.gain.gain.linearRampToValueAtTime(
        Math.max(0.05, msg.energy) * (msg.mixesGain ?? this.currentMixGain),
        now + 0.04,
      );
      return;
    }
    await this.preloadSoundboard();
    const buffer =
      this.soundboard.get(msg.soundId) ?? this.soundboard.get("click");
    if (!buffer) return;
    const gain = this.engine.ctx.createGain();
    gain.gain.value = Math.max(0.05, msg.energy) * (msg.mixesGain ?? 0.6);
    // Soft limiter headroom via dynamics compressor on master path already;
    // keep throw gains moderate.
    const src = this.engine.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = buffer.duration > 0.2;
    src.connect(gain);
    gain.connect(this.engine.gain);
    src.start();
    this.throwSources.set(msg.throwId, { gain, source: src });
    src.onended = () => this.stopThrow(msg.throwId);
  }

  private stopThrow(throwId: string): void {
    const t = this.throwSources.get(throwId);
    if (!t) return;
    try {
      t.source.stop();
    } catch {
      // already stopped
    }
    t.source.disconnect();
    t.gain.disconnect();
    this.throwSources.delete(throwId);
  }

  dispose(): void {
    for (const id of [...this.throwSources.keys()]) this.stopThrow(id);
  }
}
