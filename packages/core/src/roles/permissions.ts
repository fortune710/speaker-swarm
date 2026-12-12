import type { MessageType, Role } from "../protocol/types";

/**
 * Declarative permission matrix shared by server enforcement and web UI gating.
 *
 * Owner decision (DEF-195): Host-only controls for now.
 * Co-Controllers (`controller`) cannot change surround/preset/intensity/speed,
 * calibration, audio source, roles, or kick — only Hosts have control
 * permissions. Throw launch is allowed for nodes only when Host enables it
 * via `room.permissions` (checked separately with room state).
 *
 * Controllers are included in the matrix structure so permissions can be
 * opened later without redesigning the API.
 */
export const PERMISSIONS: Record<MessageType, Role[]> = {
  // Session lifecycle — any connected role can create/join/leave/ping
  "room.create": ["host", "controller", "node"],
  "room.created": ["host", "controller", "node"],
  "room.join": ["host", "controller", "node"],
  "room.joined": ["host", "controller", "node"],
  "room.leave": ["host", "controller", "node"],
  "room.closed": ["host", "controller", "node"],
  "presence.update": ["host", "controller", "node"],
  "presence.delta": ["host", "controller", "node"],
  relay: ["host", "controller", "node"],
  "rtc.offer": ["host", "controller", "node"],
  "rtc.answer": ["host", "controller", "node"],
  "rtc.ice": ["host", "controller", "node"],
  error: ["host", "controller", "node"],
  "clock.ping": ["host", "controller", "node"],
  "clock.pong": ["host", "controller", "node"],
  ping: ["host", "controller", "node"],
  pong: ["host", "controller", "node"],

  // Host-only control plane (Phase 1)
  "role.set": ["host"],
  "room.permissions": ["host"],
  "transport.play": ["host"],
  "transport.pause": ["host"],
  "transport.seek": ["host"],
  "transport.state": ["host"],
  "asset.load": ["host"],
  "asset.readiness": ["host"],
  "calib.prepare": ["host"],
  "calib.start": ["host"],
  "calib.cancel": ["host"],
  "calib.done": ["host"],

  // Nodes report readiness / measurements
  "asset.ready": ["host", "controller", "node"],
  "asset.failed": ["host", "controller", "node"],
  "calib.ready": ["host", "controller", "node"],
  "calib.report": ["host", "controller", "node"],
};

/** Future Co-Controller control messages — currently Host-only; listed for later enablement. */
export const FUTURE_CONTROLLER_CONTROLS: MessageType[] = [
  // When enabled: surround mode / preset / intensity / speed would land here.
];

export function can(role: Role, type: MessageType): boolean {
  const allowed = PERMISSIONS[type];
  return allowed.includes(role);
}

export function assertCan(role: Role, type: MessageType): void {
  if (!can(role, type)) {
    throw new Error(`FORBIDDEN: role ${role} cannot send ${type}`);
  }
}
