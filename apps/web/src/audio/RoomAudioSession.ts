import { applyNodeLatency } from "./applyLatency";
import { AssetCache } from "./AssetCache";
import { AudioEngine } from "./AudioEngine";
import { PlaybackEngine } from "./PlaybackEngine";
import { buildSoundboardWav, type SoundboardId, SOUNDBOARD_IDS } from "./demoAssets";
import { decodeFramePacket, encodeFramePacket } from "@swarm/core/stream";
import { LiveStreamPlayer, type PlayerStats } from "./LiveStreamPlayer";
import { OpusTranscoder, opusPlaybackSupported } from "./OpusTranscoder";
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
  /** Throw IDs whose source creation is awaiting preload. */
  private readonly pendingThrows = new Set<string>();
  /** One-shot throws that finished playing; kept until their terminal update. */
  private readonly completedThrows = new Set<string>();
  /** Asset the transport currently refers to (drives buffer selection). */
  private transportAssetId: string | null = null;
  /** Latest play/seek target while the transport waits for its asset. */
  private pendingStart: { assetId: string; hostTimeMs: number; positionMs: number } | null =
    null;
  /** Throws get their own bus so surround's master-gain mix does not apply to them. */
  private throwBus: GainNode | null = null;
  private soundboard = new Map<string, AudioBuffer>();
  /** In-flight asset loads so transport messages can wait for readiness. */
  private readonly assetLoads = new Map<string, Promise<AudioBuffer>>();
  /** Bumped on every transport command; stale async starts check it. */
  private transportGen = 0;
  private localNodeId: string | null = null;
  private hostOffsetMs = 0;
  private currentMixGain = 1;

  private readonly live = new LiveStreamPlayer(this.engine);
  private liveStreamId: string | null = null;

  constructor(private readonly client: SignalingClient) {
    this.live.onStats = (s) => this.onLiveStats?.(s);
  }

  /** Node-side live stream stats (jitter buffer state, recommended delay). */
  onLiveStats: ((s: PlayerStats) => void) | null = null;

  /** Shown to the user when a live stream cannot be played here. */
  onLiveNotice: ((message: string) => void) | null = null;
  private transcoder: OpusTranscoder | null = null;

  async onStreamStart(msg: { streamId: string; playoutDelayMs: number; codec?: "opus" | "pcm" }): Promise<void> {
    this.transcoder?.close();
    this.transcoder = null;
    if (msg.codec === "opus") {
      const g = globalThis as unknown as {
        AudioDecoder?: new (init: unknown) => never;
        EncodedAudioChunk?: new (init: unknown) => unknown;
      };
      if (!opusPlaybackSupported(g)) {
        this.liveStreamId = null;
        this.onLiveNotice?.(
          "This browser can't play the live stream (it needs Opus support). Update your browser, or ask the host to use a Chrome/Edge host.",
        );
        return;
      }
      this.transcoder = new OpusTranscoder(
        {
          createDecoder: (init) => new g.AudioDecoder!(init) as never,
          createChunk: (init) => new g.EncodedAudioChunk!(init),
        },
        (p) => {
          const b = encodeFramePacket(p);
          this.live.pushFrame(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
        },
      );
    }
    this.liveStreamId = msg.streamId;
    await this.live.start(msg.playoutDelayMs);
  }

  onStreamConfig(msg: { streamId: string; playoutDelayMs: number }): void {
    if (msg.streamId === this.liveStreamId) this.live.setDelay(msg.playoutDelayMs);
  }

  onStreamStop(msg: { streamId: string }): void {
    if (msg.streamId !== this.liveStreamId) return;
    this.endLive();
  }

  private endLive(): void {
    this.liveStreamId = null;
    this.transcoder?.close();
    this.transcoder = null;
    this.live.stop();
  }

  onLiveFrame(bytes: ArrayBuffer): void {
    if (!this.liveStreamId) return;
    if (!this.transcoder) {
      this.live.pushFrame(bytes);
      return;
    }
    try {
      this.transcoder.push(decodeFramePacket(new Uint8Array(bytes)));
    } catch {
      // malformed frame: dropped, the jitter buffer conceals it
    }
  }

  get currentLiveStreamId(): string | null {
    return this.liveStreamId;
  }

  get liveStreamActive(): boolean {
    return this.liveStreamId !== null;
  }

  setLocalNodeId(nodeId: string | null): void {
    this.localNodeId = nodeId;
  }

  setHostOffsetMs(offsetMs: number): void {
    this.hostOffsetMs = offsetMs;
    this.playback.setHostOffsetMs(offsetMs);
    this.live.setHostOffsetMs(offsetMs);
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
    const load = this.cache.load(msg.assetId, msg.url, this.client);
    this.assetLoads.set(msg.assetId, load);
    try {
      const buffer = await load;
      // Keep the playing asset's buffer; other loads just stay cached.
      if (this.transportAssetId === null || this.transportAssetId === msg.assetId) {
        this.playback.setBuffer(buffer);
      }
    } finally {
      if (this.assetLoads.get(msg.assetId) === load) this.assetLoads.delete(msg.assetId);
    }
  }

  /** Cached buffer, or wait for an in-flight asset.load of the same asset. */
  private async readyBuffer(assetId: string): Promise<AudioBuffer | undefined> {
    const cached = this.cache.get(assetId);
    if (cached) return cached;
    try {
      return await this.assetLoads.get(assetId);
    } catch {
      return undefined;
    }
  }

  /**
   * Snapshot sent to late joiners after asset.load. Playing snapshots start at
   * the position implied by their anchor; paused snapshots only seed state.
   */
  async onTransportState(msg: {
    playing: boolean;
    assetId: string | null;
    hostTimeMs: number;
    positionMs: number;
  }): Promise<void> {
    if (!msg.assetId) return;
    if (!msg.playing) {
      this.transportGen++;
      this.pendingStart = null;
      this.transportAssetId = msg.assetId;
      const cached = this.cache.get(msg.assetId);
      if (cached) this.playback.setBuffer(cached);
      this.playback.pause(msg.hostTimeMs, msg.positionMs);
      return;
    }
    // play() schedules from the anchor; a past anchor is caught up by
    // skipping ahead the elapsed time, so the joiner lands in sync.
    await this.onTransportPlay({
      assetId: msg.assetId,
      hostTimeMs: msg.hostTimeMs,
      positionMs: msg.positionMs,
    });
  }

  async onTransportPlay(msg: {
    assetId: string;
    hostTimeMs: number;
    positionMs: number;
  }): Promise<void> {
    const gen = ++this.transportGen;
    this.transportAssetId = msg.assetId;
    const start = {
      assetId: msg.assetId,
      hostTimeMs: msg.hostTimeMs,
      positionMs: msg.positionMs,
    };
    this.pendingStart = start;
    await this.ensureUnlocked();
    // asset.load may still be decoding (late joiners get it just before this).
    const buffer = await this.readyBuffer(msg.assetId);
    if (!buffer || gen !== this.transportGen) return;
    // A seek received during the wait updated `start` in place.
    this.pendingStart = null;
    this.playback.setBuffer(buffer);
    await this.playback.play(start);
  }

  onTransportPause(msg: { hostTimeMs: number; positionMs: number }): void {
    this.transportGen++;
    this.pendingStart = null;
    this.playback.pause(msg.hostTimeMs, msg.positionMs);
  }

  onTransportSeek(msg: { hostTimeMs: number; positionMs: number }): void {
    if (this.pendingStart) {
      // Play still waiting for its asset: start from the seek target instead.
      this.pendingStart.hostTimeMs = msg.hostTimeMs;
      this.pendingStart.positionMs = msg.positionMs;
      return;
    }
    const buffer = this.transportAssetId ? this.cache.get(this.transportAssetId) : undefined;
    if (buffer) this.playback.setBuffer(buffer);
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

  /** The host's mute / solo / level-match for this device. Independent of surround. */
  setDeviceGate(gain: number): void {
    this.engine.mixer.setGate(gain);
  }

  onSpatialFrame(
    mixes: Array<{
      nodeId: string;
      gain: number;
      playbackRate?: number;
      lowGain?: number;
      highGain?: number;
    }>,
  ): void {
    if (!this.localNodeId) return;
    const mine = mixes.find((m) => m.nodeId === this.localNodeId);
    if (!mine) return;
    // Zone presets split bass from mids/highs on this device; every other preset leaves it a straight wire.
    this.engine.mixer.setBands(mine.lowGain, mine.highGain);
    // Band gains are absolute, so with a split active the broadband gain stays out of the way.
    const gain = mine.lowGain !== undefined || mine.highGain !== undefined ? 1 : mine.gain;
    const now = this.engine.ctx.currentTime;
    this.engine.gain.gain.cancelScheduledValues(now);
    this.engine.gain.gain.setValueAtTime(this.currentMixGain, now);
    this.engine.gain.gain.linearRampToValueAtTime(gain, now + 0.05);
    this.currentMixGain = gain;
  }

  async onThrowState(msg: {
    throwId: string;
    soundId: string;
    energy: number;
    alive: boolean;
    mixes?: Array<{ nodeId: string; gain: number }>;
  }): Promise<void> {
    if (!msg.alive) {
      this.pendingThrows.delete(msg.throwId);
      this.completedThrows.delete(msg.throwId);
      this.stopThrow(msg.throwId);
      return;
    }
    // A one-shot sound already played for this throw; don't retrigger it.
    if (this.completedThrows.has(msg.throwId)) return;
    // This device's share of the throw; nodes absent from the mix stay silent.
    const mine = msg.mixes?.find((m) => m.nodeId === this.localNodeId);
    const deviceGain = msg.mixes ? (mine?.gain ?? 0) : 0.6;
    const target = Math.max(0.05, msg.energy) * deviceGain;

    const existing = this.throwSources.get(msg.throwId);
    if (existing) {
      const now = this.engine.ctx.currentTime;
      existing.gain.gain.cancelScheduledValues(now);
      existing.gain.gain.setValueAtTime(existing.gain.gain.value, now);
      existing.gain.gain.linearRampToValueAtTime(target, now + 0.04);
      return;
    }
    // Another update already owns creation of this throw's source.
    if (this.pendingThrows.has(msg.throwId)) return;
    this.pendingThrows.add(msg.throwId);
    try {
      await this.preloadSoundboard();
    } catch {
      this.pendingThrows.delete(msg.throwId);
      return;
    }
    // Ownership lost: terminal update, stopAll() or dispose() during the await.
    if (!this.pendingThrows.delete(msg.throwId)) return;
    const buffer =
      this.soundboard.get(msg.soundId) ?? this.soundboard.get("click");
    if (!buffer) return;
    const gain = this.engine.ctx.createGain();
    gain.gain.value = target;
    const src = this.engine.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = buffer.duration > 0.2;
    src.connect(gain);
    gain.connect(this.getThrowBus());
    src.start();
    this.throwSources.set(msg.throwId, { gain, source: src });
    src.onended = () => {
      if (this.throwSources.get(msg.throwId)?.source === src) {
        // Release the nodes, but remember the throw until alive: false.
        this.stopThrow(msg.throwId);
        this.completedThrows.add(msg.throwId);
      }
    };
  }

  private getThrowBus(): GainNode {
    if (!this.throwBus) {
      this.throwBus = this.engine.ctx.createGain();
      this.throwBus.gain.value = 1;
      // Through the device gate (mute / solo / level) and then the volume slider, but past the
      // spatial gain and the crossover filters.
      this.throwBus.connect(this.engine.mixer.output);
    }
    return this.throwBus;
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

  /**
   * Silence everything this session is playing (room closed / explicit leave).
   * The session stays usable for a later room.
   */
  stopAll(): void {
    this.pendingThrows.clear();
    for (const id of [...this.throwSources.keys()]) this.stopThrow(id);
    this.completedThrows.clear();
    this.transportGen++;
    this.pendingStart = null;
    this.transportAssetId = null;
    this.playback.stop();
    // A node that left the room must stop reporting stats for a stream it no longer belongs to.
    this.endLive();
    const now = this.engine.ctx.currentTime;
    this.engine.gain.gain.cancelScheduledValues(now);
    this.engine.gain.gain.setValueAtTime(1, now);
    this.currentMixGain = 1;
    this.engine.mixer.setBands(undefined, undefined);
    this.engine.mixer.setGate(1);
  }

  dispose(): void {
    this.stopAll();
    this.transcoder?.close();
    this.live.dispose();
    this.playback.dispose();
    this.throwBus?.disconnect();
    this.throwBus = null;
  }
}
