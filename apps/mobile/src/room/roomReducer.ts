import type { NodeHealthStatus, PresenceNode, Role } from "@swarm/core/protocol";

import type { PlaybackState } from "@/playback/PlaybackSession";

export interface RoomSession {
  code: string;
  nodeId: string;
  role: Role;
  resumeToken: string;
  joinToken?: string;
}

export interface ClockInfo {
  offsetMs: number;
  medianRttMs: number;
  samples: number;
}

export interface RoomState {
  status: "idle" | "connecting" | "joined" | "error";
  error?: string;
  session?: RoomSession;
  nodes: PresenceNode[];
  throwAllowed: boolean;
  serverReachable: boolean;
  clock: ClockInfo;
  playback: PlaybackState;
  notice?: string;
}

export const initialRoomState: RoomState = {
  status: "idle",
  nodes: [],
  throwAllowed: false,
  serverReachable: false,
  clock: { offsetMs: 0, medianRttMs: 0, samples: 0 },
  playback: { status: "idle", assetId: null, skewMs: null },
};

export type RoomAction =
  | { type: "connecting" }
  | { type: "joined"; session: RoomSession; nodes: PresenceNode[]; throwAllowed: boolean }
  /** This device created the room (`room.created`); presence follows in a separate update. */
  | { type: "hosted"; session: RoomSession }
  | { type: "presence"; nodes: PresenceNode[] }
  | { type: "presenceDelta"; added?: PresenceNode[]; updated?: PresenceNode[]; removed?: string[] }
  | { type: "permissions"; throwAllowed: boolean }
  | { type: "closed"; reason: "host_left" | "idle" | "explicit" }
  | { type: "failed"; error: string }
  | { type: "rejected"; error: string }
  | { type: "clock"; clock: ClockInfo }
  | { type: "playback"; playback: PlaybackState }
  | { type: "reachable"; reachable: boolean }
  | { type: "left" };

const CLOSED_NOTICE = {
  host_left: "The host closed the room.",
  idle: "The room closed after being idle.",
  explicit: "The room was closed.",
} as const;

export function roomReducer(state: RoomState, action: RoomAction): RoomState {
  switch (action.type) {
    case "connecting":
      return { ...state, status: "connecting", error: undefined, notice: undefined };

    case "joined":
      return {
        ...state,
        status: "joined",
        session: action.session,
        nodes: action.nodes,
        throwAllowed: action.throwAllowed,
        error: undefined,
        notice: undefined,
      };

    case "hosted":
      return {
        ...state,
        status: "joined",
        session: action.session,
        nodes: [],
        throwAllowed: false,
        error: undefined,
        notice: undefined,
      };

    case "presence":
      return { ...state, nodes: action.nodes };

    case "presenceDelta": {
      let nodes = state.nodes.filter((n) => !action.removed?.includes(n.nodeId));
      for (const added of action.added ?? []) {
        if (!nodes.some((n) => n.nodeId === added.nodeId)) nodes = [...nodes, added];
      }
      for (const updated of action.updated ?? []) {
        nodes = nodes.some((n) => n.nodeId === updated.nodeId)
          ? nodes.map((n) => (n.nodeId === updated.nodeId ? updated : n))
          : [...nodes, updated];
      }
      // Keep our own role in step when the host promotes or demotes this device.
      const self = action.updated?.find((n) => n.nodeId === state.session?.nodeId);
      const session = self && state.session ? { ...state.session, role: self.role } : state.session;
      return { ...state, nodes, session };
    }

    case "permissions":
      return { ...state, throwAllowed: action.throwAllowed };

    case "closed":
      return {
        ...initialRoomState,
        serverReachable: state.serverReachable,
        notice: CLOSED_NOTICE[action.reason],
      };

    case "failed":
      return {
        ...state,
        status: state.session ? state.status : "error",
        error: action.error,
      };

    case "rejected":
      // The server refused our membership (room gone): drop the session, keep the reason.
      return {
        ...initialRoomState,
        status: "error",
        serverReachable: state.serverReachable,
        error: action.error,
      };

    case "clock":
      return state.status === "joined" ? { ...state, clock: action.clock } : state;

    case "playback":
      return state.status === "joined" ? { ...state, playback: action.playback } : state;

    case "reachable":
      return { ...state, serverReachable: action.reachable };

    case "left":
      return { ...initialRoomState, serverReachable: state.serverReachable };
  }
}

/** Battery level at or below which this node reports `low_battery`. */
export const LOW_BATTERY_LEVEL = 0.15;

export interface NodeHealthReport {
  status: NodeHealthStatus;
  visibility: "visible" | "hidden";
  batteryLevel?: number;
}

/** Health this node reports to the host (DEF-206): degraded when backgrounded, low_battery near empty. */
export function computeNodeHealth(input: { visible: boolean; batteryLevel?: number }): NodeHealthReport {
  const { visible, batteryLevel } = input;
  const status: NodeHealthStatus =
    batteryLevel !== undefined && batteryLevel <= LOW_BATTERY_LEVEL
      ? "low_battery"
      : visible
        ? "ok"
        : "degraded";
  return { status, visibility: visible ? "visible" : "hidden", batteryLevel };
}
