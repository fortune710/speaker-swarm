/** Protocol version — bump only on breaking wire changes. */
export const PROTOCOL_VERSION = 1 as const;

export type Role = "host" | "controller" | "node";

export type ErrorCode =
  | "ROOM_NOT_FOUND"
  | "ROOM_EXPIRED"
  | "ROOM_FULL"
  | "BAD_MESSAGE"
  | "UNSUPPORTED_VERSION"
  | "FORBIDDEN";

export type MessageType =
  | "room.create"
  | "room.created"
  | "room.join"
  | "room.joined"
  | "room.leave"
  | "room.closed"
  | "presence.update"
  | "presence.delta"
  | "relay"
  | "rtc.offer"
  | "rtc.answer"
  | "rtc.ice"
  | "error"
  | "clock.ping"
  | "clock.pong"
  | "role.set"
  | "room.permissions"
  | "transport.play"
  | "transport.pause"
  | "transport.seek"
  | "transport.state"
  | "asset.load"
  | "asset.ready"
  | "asset.failed"
  | "asset.readiness"
  | "calib.prepare"
  | "calib.ready"
  | "calib.start"
  | "calib.cancel"
  | "calib.report"
  | "calib.done"
  | "layout.update"
  | "layout.override"
  | "layout.transform"
  | "layout.reset"
  | "latency.report"
  | "latency.state"
  | "delay.trim"
  | "endpoint.add"
  | "endpoint.remove"
  | "surround.set"
  | "surround.state"
  | "audio.energy"
  | "spatial.frame"
  | "calib.single"
  | "device.set"
  | "device.state"
  | "device.normalize"
  | "throw.intent"
  | "throw.state"
  | "spotlight.state"
  | "node.health"
  | "demo.play"
  | "stream.start"
  | "stream.stop"
  | "stream.config"
  | "stream.stats"
  | "ping"
  | "pong";

export type NodeHealthStatus = "ok" | "degraded" | "offline" | "low_battery";

export interface PresenceNode {
  nodeId: string;
  role: Role;
  displayName?: string;
  connected: boolean;
  lastSeenHostMs: number;
  calibrated?: boolean;
  throwAllowed?: boolean;
  health?: NodeHealthStatus;
  batteryLevel?: number;
  outputLatencyMs?: number;
  delayTrimMs?: number;
  skewWarning?: boolean;
  speakerType?: "phone" | "tablet" | "laptop" | "bluetooth_speaker";
  virtual?: boolean;
  /** Host has muted this speaker. */
  muted?: boolean;
  /** Host has soloed this speaker. */
  solo?: boolean;
  /** Linear level-match gain (1 = untouched). */
  levelGain?: number;
}

export interface EnvelopeBase {
  v: typeof PROTOCOL_VERSION;
  type: MessageType;
  id?: string;
  ts?: number;
}

export const ROOM_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 4;
export const MAX_ROOM_NODES = 30;
