import { z } from "zod";
import { PROTOCOL_VERSION, ROOM_CODE_ALPHABET } from "./types";

const roleSchema = z.enum(["host", "controller", "node"]);
export const speakerTypeSchema = z.enum(["phone", "tablet", "laptop", "bluetooth_speaker"]);
const errorCodeSchema = z.enum([
  "ROOM_NOT_FOUND",
  "ROOM_EXPIRED",
  "ROOM_FULL",
  "BAD_MESSAGE",
  "UNSUPPORTED_VERSION",
  "FORBIDDEN",
]);

export const envelopeBase = z.object({
  v: z.literal(PROTOCOL_VERSION),
  id: z.string().optional(),
  ts: z.number().optional(),
});

export const presenceNodeSchema = z.object({
  nodeId: z.string().min(1),
  role: roleSchema,
  displayName: z.string().optional(),
  connected: z.boolean(),
  lastSeenHostMs: z.number(),
  calibrated: z.boolean().optional(),
  throwAllowed: z.boolean().optional(),
  health: z.enum(["ok", "degraded", "offline", "low_battery"]).optional(),
  batteryLevel: z.number().min(0).max(1).optional(),
  outputLatencyMs: z.number().optional(),
  delayTrimMs: z.number().optional(),
  skewWarning: z.boolean().optional(),
  /** What kind of speaker this node is; absent means "unknown/phone-like". */
  speakerType: speakerTypeSchema.optional(),
  /** True for a speaker the host drives natively (e.g. a Bluetooth speaker): it has no socket of its own. */
  virtual: z.boolean().optional(),
  muted: z.boolean().optional(),
  solo: z.boolean().optional(),
  levelGain: z.number().min(0).max(1).optional(),
});

export const vec2Schema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

export const layoutNodeSchema = z.object({
  nodeId: z.string().min(1),
  position: vec2Schema,
  uncertaintyM: z.number().nonnegative().default(0.5),
  calibrated: z.boolean().default(false),
  manualOverride: z.boolean().optional(),
});

export const roomCreateSchema = envelopeBase.extend({
  type: z.literal("room.create"),
  displayName: z.string().optional(),
});

export const roomCreatedSchema = envelopeBase.extend({
  type: z.literal("room.created"),
  code: z.string().length(4),
  joinToken: z.string().min(1),
  nodeId: z.string().min(1),
  resumeToken: z.string().min(1),
  role: z.literal("host"),
});

export const roomJoinSchema = envelopeBase.extend({
  type: z.literal("room.join"),
  code: z
    .string()
    .length(4)
    .regex(new RegExp(`^[${ROOM_CODE_ALPHABET}]+$`)),
  joinToken: z.string().optional(),
  resumeToken: z.string().optional(),
  displayName: z.string().optional(),
  /** The device's own guess (from its user agent); the host may override it with `device.set`. */
  speakerType: speakerTypeSchema.optional(),
});

export const roomJoinedSchema = envelopeBase.extend({
  type: z.literal("room.joined"),
  code: z.string().length(4),
  nodeId: z.string().min(1),
  resumeToken: z.string().min(1),
  role: roleSchema,
  nodes: z.array(presenceNodeSchema),
  throwAllowed: z.boolean().default(false),
  serverTimeMs: z.number(),
});

export const roomLeaveSchema = envelopeBase.extend({
  type: z.literal("room.leave"),
});

export const roomClosedSchema = envelopeBase.extend({
  type: z.literal("room.closed"),
  code: z.string().length(4),
  reason: z.enum(["host_left", "idle", "explicit"]),
});

export const presenceUpdateSchema = envelopeBase.extend({
  type: z.literal("presence.update"),
  nodes: z.array(presenceNodeSchema),
});

export const presenceDeltaSchema = envelopeBase.extend({
  type: z.literal("presence.delta"),
  added: z.array(presenceNodeSchema).optional(),
  updated: z.array(presenceNodeSchema).optional(),
  removed: z.array(z.string()).optional(),
});

export const relaySchema = envelopeBase.extend({
  type: z.literal("relay"),
  to: z.union([z.literal("*"), z.string().min(1)]),
  payload: z.unknown(),
  from: z.string().min(1).optional(),
});

export const rtcOfferSchema = envelopeBase.extend({
  type: z.literal("rtc.offer"),
  to: z.string().min(1),
  sdp: z.string().min(1),
  from: z.string().min(1).optional(),
});

export const rtcAnswerSchema = envelopeBase.extend({
  type: z.literal("rtc.answer"),
  to: z.string().min(1),
  sdp: z.string().min(1),
  from: z.string().min(1).optional(),
});

export const rtcIceSchema = envelopeBase.extend({
  type: z.literal("rtc.ice"),
  to: z.string().min(1),
  candidate: z.string(),
  sdpMid: z.string().nullable().optional(),
  sdpMLineIndex: z.number().nullable().optional(),
  from: z.string().min(1).optional(),
});

export const errorSchema = envelopeBase.extend({
  type: z.literal("error"),
  code: errorCodeSchema,
  message: z.string(),
  refId: z.string().optional(),
});

export const clockPingSchema = envelopeBase.extend({
  type: z.literal("clock.ping"),
  t0: z.number(),
});

export const clockPongSchema = envelopeBase.extend({
  type: z.literal("clock.pong"),
  t0: z.number(),
  t1: z.number(),
  t2: z.number(),
});

export const roleSetSchema = envelopeBase.extend({
  type: z.literal("role.set"),
  nodeId: z.string().min(1),
  role: z.enum(["controller", "node"]),
});

export const roomPermissionsSchema = envelopeBase.extend({
  type: z.literal("room.permissions"),
  throwAllowed: z.boolean(),
});

export const transportPlaySchema = envelopeBase.extend({
  type: z.literal("transport.play"),
  assetId: z.string().min(1),
  hostTimeMs: z.number(),
  positionMs: z.number().default(0),
});

export const transportPauseSchema = envelopeBase.extend({
  type: z.literal("transport.pause"),
  hostTimeMs: z.number(),
  positionMs: z.number(),
});

export const transportSeekSchema = envelopeBase.extend({
  type: z.literal("transport.seek"),
  hostTimeMs: z.number(),
  positionMs: z.number(),
});

export const transportStateSchema = envelopeBase.extend({
  type: z.literal("transport.state"),
  playing: z.boolean(),
  assetId: z.string().nullable(),
  positionMs: z.number(),
  hostTimeMs: z.number(),
});

export const assetLoadSchema = envelopeBase.extend({
  type: z.literal("asset.load"),
  assetId: z.string().min(1),
  url: z.string().min(1),
  sha256: z.string().optional(),
  mime: z.string().optional(),
  bytes: z.number().optional(),
});

export const assetReadySchema = envelopeBase.extend({
  type: z.literal("asset.ready"),
  assetId: z.string().min(1),
  decodeMs: z.number(),
  bytes: z.number(),
});

export const assetFailedSchema = envelopeBase.extend({
  type: z.literal("asset.failed"),
  assetId: z.string().min(1),
  reason: z.string(),
});

export const assetReadinessSchema = envelopeBase.extend({
  type: z.literal("asset.readiness"),
  assetId: z.string().min(1),
  ready: z.array(z.string()),
  pending: z.array(z.string()),
  failed: z.array(z.string()),
});

export const chirpSpecSchema = z.object({
  kind: z.enum(["log_sweep", "golay"]),
  f0: z.number().default(2000),
  f1: z.number().default(10000),
  durationMs: z.number().default(300),
  fadeMs: z.number().default(5),
  amplitude: z.number().default(0.8),
  golayOrder: z.number().int().optional(),
});

export const calibSlotSchema = z.object({
  nodeId: z.string().min(1),
  hostTimeMs: z.number(),
  rep: z.number().int().nonnegative(),
});

export const calibPrepareSchema = envelopeBase.extend({
  type: z.literal("calib.prepare"),
  sessionId: z.string().min(1),
});

export const calibReadySchema = envelopeBase.extend({
  type: z.literal("calib.ready"),
  sessionId: z.string().min(1),
  mic: z.enum(["ok", "denied", "error"]),
  constraintsHonored: z.boolean().optional(),
});

export const calibStartSchema = envelopeBase.extend({
  type: z.literal("calib.start"),
  sessionId: z.string().min(1),
  schedule: z.array(calibSlotSchema),
  chirpSpec: chirpSpecSchema,
  reps: z.number().int().positive().default(1),
});

export const calibCancelSchema = envelopeBase.extend({
  type: z.literal("calib.cancel"),
  sessionId: z.string().min(1),
});

/** Scalar-only measurement — raw audio must never appear here. */
export const calibMeasurementSchema = z.object({
  emitterNodeId: z.string().min(1),
  rep: z.number().int().nonnegative(),
  toaHostMs: z.number().finite(),
  tdoaMs: z.number().finite().optional(),
  confidence: z.number().min(0).max(1),
  peakSample: z.number().optional(),
  snrDb: z.number().optional(),
  /** Loudness of the received chirp in dB (scalar only), used by "Match volumes". */
  levelDb: z.number().finite().optional(),
});

export const calibReportSchema = envelopeBase.extend({
  type: z.literal("calib.report"),
  sessionId: z.string().min(1),
  measurements: z.array(calibMeasurementSchema).max(64),
});

/** Host asks to measure just one speaker (a new device, or one that was moved). */
export const calibSingleSchema = envelopeBase.extend({
  type: z.literal("calib.single"),
  nodeId: z.string().min(1),
});

export const calibDoneSchema = envelopeBase.extend({
  type: z.literal("calib.done"),
  sessionId: z.string().min(1),
});

export const layoutUpdateSchema = envelopeBase.extend({
  type: z.literal("layout.update"),
  nodes: z.array(layoutNodeSchema),
  mode: z.enum(["mds", "line", "point", "empty", "manual"]).optional(),
  transform: z
    .object({
      rotationRad: z.number().finite().default(0),
      flipX: z.boolean().default(false),
      flipY: z.boolean().default(false),
    })
    .optional(),
});

export const layoutOverrideSchema = envelopeBase.extend({
  type: z.literal("layout.override"),
  nodeId: z.string().min(1),
  position: vec2Schema,
});

export const layoutTransformSchema = envelopeBase.extend({
  type: z.literal("layout.transform"),
  rotationRad: z.number().finite(),
  flipX: z.boolean(),
  flipY: z.boolean(),
});

export const layoutResetSchema = envelopeBase.extend({
  type: z.literal("layout.reset"),
  nodeId: z.string().min(1).optional(),
});

export const latencyReportSchema = envelopeBase.extend({
  type: z.literal("latency.report"),
  sessionId: z.string().min(1),
  measuredOutputLatencyMs: z.number().finite().nonnegative(),
  confidence: z.number().min(0).max(1).default(1),
});

export const latencyStateSchema = envelopeBase.extend({
  type: z.literal("latency.state"),
  nodes: z.array(
    z.object({
      nodeId: z.string().min(1),
      measuredOutputLatencyMs: z.number().finite(),
      delayTrimMs: z.number().finite().default(0),
      skewWarning: z.boolean().default(false),
      sessionId: z.string().optional(),
      calibratedAtHostMs: z.number().finite().optional(),
    }),
  ),
});

/** The host registers a speaker it plays to natively (e.g. a Bluetooth speaker paired to the host). */
export const endpointAddSchema = envelopeBase.extend({
  type: z.literal("endpoint.add"),
  endpointId: z.string().min(1).max(128),
  displayName: z.string().min(1).max(80),
  speakerType: speakerTypeSchema,
});

export const endpointRemoveSchema = envelopeBase.extend({
  type: z.literal("endpoint.remove"),
  endpointId: z.string().min(1).max(128),
});

export const delayTrimSchema = envelopeBase.extend({
  type: z.literal("delay.trim"),
  nodeId: z.string().min(1),
  delayTrimMs: z.number().finite().min(-50).max(50),
});

export const surroundPresetIdSchema = z.enum(["noop", "gentle_drift", "room_orbit", "zone_split", "energy_reactive"]);

export const surroundSetSchema = envelopeBase.extend({
  type: z.literal("surround.set"),
  enabled: z.boolean().optional(),
  presetId: surroundPresetIdSchema.optional(),
  intensity: z.enum(["subtle", "balanced", "dramatic"]).optional(),
  speed: z.enum(["slow", "medium", "dynamic"]).optional(),
});

/** The host's reading of the music: a few scalars, never audio. */
export const audioEnergySchema = envelopeBase.extend({
  type: z.literal("audio.energy"),
  level: z.number().min(0).max(1),
  beatCount: z.number().int().min(0),
  beat: z.boolean().optional(),
});

export const surroundStateSchema = envelopeBase.extend({
  type: z.literal("surround.state"),
  enabled: z.boolean(),
  presetId: surroundPresetIdSchema,
  intensity: z.enum(["subtle", "balanced", "dramatic"]),
  speed: z.enum(["slow", "medium", "dynamic"]),
  epochHostMs: z.number(),
});

const nodeMixSchema = z.object({
  nodeId: z.string().min(1),
  gain: z.number(),
  pan: z.number().default(0),
  delayMs: z.number().default(0),
  playbackRate: z.number().default(1),
  /**
   * Absolute bass and mid/high band gains (Smart Zone Split). When present they replace `gain`;
   * absent means one broadband `gain`.
   */
  lowGain: z.number().min(0).max(1).optional(),
  highGain: z.number().min(0).max(1).optional(),
});

export const spatialFrameSchema = envelopeBase.extend({
  type: z.literal("spatial.frame"),
  hostTimeMs: z.number(),
  soundId: z.string().default("primary"),
  position: vec2Schema,
  mixes: z.array(nodeMixSchema),
});

export const deviceSetSchema = envelopeBase.extend({
  type: z.literal("device.set"),
  nodeId: z.string().min(1),
  muted: z.boolean().optional(),
  solo: z.boolean().optional(),
  displayName: z.string().min(1).max(40).optional(),
  speakerType: speakerTypeSchema.optional(),
});

export const deviceStateSchema = envelopeBase.extend({
  type: z.literal("device.state"),
  devices: z.array(
    z.object({
      nodeId: z.string().min(1),
      muted: z.boolean(),
      solo: z.boolean(),
      levelGain: z.number().min(0).max(1),
      speakerType: speakerTypeSchema.optional(),
      displayName: z.string().optional(),
    }),
  ),
});

export const deviceNormalizeSchema = envelopeBase.extend({
  type: z.literal("device.normalize"),
});

export const throwIntentSchema = envelopeBase.extend({
  type: z.literal("throw.intent"),
  soundId: z.string().min(1),
  origin: vec2Schema,
  velocity: vec2Schema,
  targetNodeId: z.string().optional(),
  hostTimeMs: z.number(),
});

/** The hand-off spotlight started or ended; clients use it for visual feedback only. */
export const spotlightStateSchema = envelopeBase.extend({
  type: z.literal("spotlight.state"),
  active: z.boolean(),
  targetNodeIds: z.array(z.string().min(1)),
  startedHostMs: z.number(),
  rampMs: z.number(),
  holdMs: z.number(),
  releaseMs: z.number(),
});

export const throwStateSchema = envelopeBase.extend({
  type: z.literal("throw.state"),
  throwId: z.string().min(1),
  soundId: z.string().min(1),
  position: vec2Schema,
  velocity: vec2Schema,
  energy: z.number(),
  alive: z.boolean(),
  hostTimeMs: z.number(),
  /** Per-device spatial mix for this throw (each node applies its own gain). */
  mixes: z.array(nodeMixSchema).optional(),
});

export const nodeHealthSchema = envelopeBase.extend({
  type: z.literal("node.health"),
  status: z.enum(["ok", "degraded", "offline", "low_battery"]),
  batteryLevel: z.number().min(0).max(1).optional(),
  visibility: z.enum(["visible", "hidden", "unknown"]).optional(),
});

export const demoPlaySchema = envelopeBase.extend({
  type: z.literal("demo.play"),
  demoId: z.enum(["flying_bee", "rolling_thunder", "ping_pong", "soundboard"]),
  soundId: z.string().optional(),
});

// ───────── Live streaming (DEF-221/222) ─────────

export const streamSourceKindSchema = z.enum(["system-audio", "browser-tab"]);

export const streamStartSchema = envelopeBase.extend({
  type: z.literal("stream.start"),
  streamId: z.string().min(1),
  sourceKind: streamSourceKindSchema,
  codec: z.enum(["opus", "pcm"]),
  // The receiver decodes exactly this format (20 ms, 48 kHz, stereo); anything else would turn
  // every frame into concealment, so it is rejected at the door instead of announced.
  frameMs: z.literal(20).default(20),
  sampleRate: z.literal(48000).default(48000),
  channels: z.literal(2).default(2),
  /** Shared playout delay; every node plays capture time + this. 150–500 ms. */
  playoutDelayMs: z.number().min(150).max(500).default(250),
});

export const streamStopSchema = envelopeBase.extend({
  type: z.literal("stream.stop"),
  streamId: z.string().min(1),
  reason: z.enum(["host-stopped", "source-ended", "error"]),
});

export const streamConfigSchema = envelopeBase.extend({
  type: z.literal("stream.config"),
  streamId: z.string().min(1),
  playoutDelayMs: z.number().min(150).max(500),
});

/** Node → host: what this node's jitter buffer recommends and how it is coping. */
export const streamStatsSchema = envelopeBase.extend({
  type: z.literal("stream.stats"),
  streamId: z.string().min(1),
  recommendedDelayMs: z.number().min(0).max(5000),
  jitterMs: z.number().min(0),
  concealed: z.number().int().min(0),
  rebuffers: z.number().int().min(0),
  queueFrames: z.number().int().min(0),
});

export const pingSchema = envelopeBase.extend({
  type: z.literal("ping"),
});

export const pongSchema = envelopeBase.extend({
  type: z.literal("pong"),
});

export const clientMessageSchema = z.discriminatedUnion("type", [
  roomCreateSchema,
  roomJoinSchema,
  roomLeaveSchema,
  relaySchema,
  rtcOfferSchema,
  rtcAnswerSchema,
  rtcIceSchema,
  clockPingSchema,
  roleSetSchema,
  roomPermissionsSchema,
  transportPlaySchema,
  transportPauseSchema,
  transportSeekSchema,
  assetReadySchema,
  assetFailedSchema,
  calibReadySchema,
  calibPrepareSchema,
  calibStartSchema,
  calibCancelSchema,
  calibSingleSchema,
  calibReportSchema,
  layoutOverrideSchema,
  layoutTransformSchema,
  layoutResetSchema,
  latencyReportSchema,
  delayTrimSchema,
  endpointAddSchema,
  endpointRemoveSchema,
  surroundSetSchema,
  audioEnergySchema,
  deviceSetSchema,
  deviceNormalizeSchema,
  throwIntentSchema,
  nodeHealthSchema,
  demoPlaySchema,
  streamStartSchema,
  streamStopSchema,
  streamConfigSchema,
  streamStatsSchema,
  pingSchema,
]);

export const serverMessageSchema = z.discriminatedUnion("type", [
  roomCreatedSchema,
  roomJoinedSchema,
  roomClosedSchema,
  presenceUpdateSchema,
  presenceDeltaSchema,
  relaySchema,
  rtcOfferSchema,
  rtcAnswerSchema,
  rtcIceSchema,
  errorSchema,
  clockPongSchema,
  transportPlaySchema,
  transportPauseSchema,
  transportSeekSchema,
  transportStateSchema,
  assetLoadSchema,
  assetReadinessSchema,
  calibPrepareSchema,
  calibStartSchema,
  calibCancelSchema,
  calibDoneSchema,
  roomPermissionsSchema,
  layoutUpdateSchema,
  latencyStateSchema,
  surroundStateSchema,
  spatialFrameSchema,
  deviceStateSchema,
  throwStateSchema,
  spotlightStateSchema,
  demoPlaySchema,
  streamStartSchema,
  streamStopSchema,
  streamConfigSchema,
  streamStatsSchema,
  pongSchema,
]);

export const anyMessageSchema = z.union([
  clientMessageSchema,
  serverMessageSchema,
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type AnyMessage = z.infer<typeof anyMessageSchema>;
export type ChirpSpec = z.infer<typeof chirpSpecSchema>;
export type CalibMeasurement = z.infer<typeof calibMeasurementSchema>;

export function parseMessage(raw: unknown): AnyMessage {
  return anyMessageSchema.parse(raw);
}

export function safeParseMessage(raw: unknown) {
  return anyMessageSchema.safeParse(raw);
}
