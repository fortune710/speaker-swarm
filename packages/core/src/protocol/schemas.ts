import { z } from "zod";
import { PROTOCOL_VERSION, ROOM_CODE_ALPHABET } from "./types";

const roleSchema = z.enum(["host", "controller", "node"]);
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
  toaHostMs: z.number(),
  tdoaMs: z.number().optional(),
  confidence: z.number().min(0).max(1),
  peakSample: z.number().optional(),
  snrDb: z.number().optional(),
});

export const calibReportSchema = envelopeBase.extend({
  type: z.literal("calib.report"),
  sessionId: z.string().min(1),
  measurements: z.array(calibMeasurementSchema).max(64),
});

export const calibDoneSchema = envelopeBase.extend({
  type: z.literal("calib.done"),
  sessionId: z.string().min(1),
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
  calibReportSchema,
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
