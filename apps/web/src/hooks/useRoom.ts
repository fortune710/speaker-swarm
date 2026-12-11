import {
  ClockService,
  type PresenceNode,
  type Role,
  type ServerMessage,
  type SessionMetrics,
} from "@swarm/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalibrationSession, type CalibUiState } from "../audio/CalibrationSession";
import { getSignalingClient, type SignalingClient } from "../signaling/SignalingClient";
import { useNodeHealth } from "./useNodeHealth";
import { mark, getMark } from "../lib/telemetry";

const RESUME_KEY = "swarm.resume";

export interface RoomSession {
  code: string;
  nodeId: string;
  role: Role;
  resumeToken: string;
  joinToken?: string;
}

export interface LayoutNodeState {
  nodeId: string;
  position: { x: number; y: number };
  uncertaintyM: number;
  calibrated: boolean;
  manualOverride?: boolean;
}

export interface SurroundUiState {
  enabled: boolean;
  presetId: "noop" | "gentle_drift" | "room_orbit";
  intensity: "subtle" | "balanced" | "dramatic";
  speed: "slow" | "medium" | "dynamic";
  epochHostMs: number;
}

export interface RoomState {
  status: "idle" | "connecting" | "joined" | "error";
  error?: string;
  errorCode?: string;
  session?: RoomSession;
  nodes: PresenceNode[];
  throwAllowed: boolean;
  serverReachable: boolean;
  calib: CalibUiState;
  layout: LayoutNodeState[];
  layoutTransform: { rotationRad: number; flipX: boolean; flipY: boolean };
  surround: SurroundUiState;
  latencyByNode: Record<
    string,
    {
      measuredOutputLatencyMs: number;
      delayTrimMs: number;
      skewWarning: boolean;
    }
  >;
  soundPosition: { x: number; y: number } | null;
  throws: Array<{
    throwId: string;
    soundId: string;
    position: { x: number; y: number };
    alive: boolean;
  }>;
  metrics: SessionMetrics;
  notice?: string;
}

function loadResume(): RoomSession | null {
  try {
    const raw = sessionStorage.getItem(RESUME_KEY);
    return raw ? (JSON.parse(raw) as RoomSession) : null;
  } catch {
    return null;
  }
}

function saveResume(session: RoomSession | null): void {
  if (!session) {
    sessionStorage.removeItem(RESUME_KEY);
    return;
  }
  sessionStorage.setItem(RESUME_KEY, JSON.stringify(session));
}

const defaultSurround: SurroundUiState = {
  enabled: false,
  presetId: "gentle_drift",
  intensity: "subtle",
  speed: "medium",
  epochHostMs: 0,
};

export function useRoom() {
  const clientRef = useRef<SignalingClient>(getSignalingClient());
  const clockRef = useRef<ClockService | null>(null);
  const sessionRef = useRef<RoomSession | undefined>(undefined);
  const calibRef = useRef<CalibrationSession | null>(null);
  const joinStarted = useRef<number | null>(null);
  const [state, setState] = useState<RoomState>({
    status: "idle",
    nodes: [],
    throwAllowed: false,
    serverReachable: false,
    calib: { active: false, micOn: false, sessionId: null },
    layout: [],
    layoutTransform: { rotationRad: 0, flipX: false, flipY: false },
    surround: defaultSurround,
    latencyByNode: {},
    soundPosition: null,
    throws: [],
    metrics: {},
  });

  useNodeHealth(clientRef.current, state.status === "joined");

  const handleServerMessage = useCallback((msg: ServerMessage) => {
    switch (msg.type) {
      case "room.created": {
        const session: RoomSession = {
          code: msg.code,
          nodeId: msg.nodeId,
          role: "host",
          resumeToken: msg.resumeToken,
          joinToken: msg.joinToken,
        };
        sessionRef.current = session;
        saveResume(session);
        setState((s) => ({
          ...s,
          status: "joined",
          session,
          error: undefined,
          metrics: {
            ...s.metrics,
            timeToJoinMs: joinStarted.current
              ? performance.now() - joinStarted.current
              : undefined,
          },
        }));
        clockRef.current?.start();
        break;
      }
      case "room.joined": {
        setState((s) => {
          const session: RoomSession = {
            code: msg.code,
            nodeId: msg.nodeId,
            role: msg.role,
            resumeToken: msg.resumeToken,
            joinToken: s.session?.joinToken ?? loadResume()?.joinToken,
          };
          sessionRef.current = session;
          saveResume(session);
          return {
            ...s,
            status: "joined",
            session,
            nodes: msg.nodes,
            throwAllowed: msg.throwAllowed,
            error: undefined,
            metrics: {
              ...s.metrics,
              timeToJoinMs: joinStarted.current
                ? performance.now() - joinStarted.current
                : s.metrics.timeToJoinMs,
            },
          };
        });
        clockRef.current?.start();
        clockRef.current?.burst();
        break;
      }
      case "presence.update":
        setState((s) => ({ ...s, nodes: msg.nodes }));
        break;
      case "presence.delta":
        setState((s) => {
          let nodes = [...s.nodes];
          if (msg.removed) {
            nodes = nodes.filter((n) => !msg.removed!.includes(n.nodeId));
          }
          if (msg.added) {
            for (const a of msg.added) {
              if (!nodes.find((n) => n.nodeId === a.nodeId)) nodes.push(a);
            }
          }
          if (msg.updated) {
            for (const u of msg.updated) {
              const i = nodes.findIndex((n) => n.nodeId === u.nodeId);
              if (i >= 0) nodes[i] = u;
              else nodes.push(u);
              if (s.session?.nodeId === u.nodeId) {
                const session = { ...s.session!, role: u.role };
                sessionRef.current = session;
                return {
                  ...s,
                  nodes,
                  session,
                  throwAllowed: u.throwAllowed ?? s.throwAllowed,
                };
              }
            }
          }
          return { ...s, nodes };
        });
        break;
      case "room.permissions":
        setState((s) => ({ ...s, throwAllowed: msg.throwAllowed }));
        break;
      case "layout.update":
        setState((s) => ({
          ...s,
          layout: msg.nodes,
          layoutTransform: msg.transform ?? s.layoutTransform,
        }));
        break;
      case "latency.state":
        setState((s) => {
          const latencyByNode = { ...s.latencyByNode };
          for (const n of msg.nodes) {
            latencyByNode[n.nodeId] = {
              measuredOutputLatencyMs: n.measuredOutputLatencyMs,
              delayTrimMs: n.delayTrimMs,
              skewWarning: n.skewWarning,
            };
          }
          return { ...s, latencyByNode };
        });
        break;
      case "surround.state":
        setState((s) => ({
          ...s,
          surround: {
            enabled: msg.enabled,
            presetId: msg.presetId,
            intensity: msg.intensity,
            speed: msg.speed,
            epochHostMs: msg.epochHostMs,
          },
        }));
        break;
      case "spatial.frame":
        setState((s) => ({ ...s, soundPosition: msg.position }));
        break;
      case "throw.state":
        setState((s) => {
          const throws = s.throws.filter((t) => t.throwId !== msg.throwId && t.alive);
          if (msg.alive) {
            throws.push({
              throwId: msg.throwId,
              soundId: msg.soundId,
              position: msg.position,
              alive: msg.alive,
            });
          }
          return {
            ...s,
            throws,
            soundPosition: msg.alive ? msg.position : s.soundPosition,
          };
        });
        break;
      case "calib.prepare":
        void calibRef.current?.onPrepare(msg.sessionId);
        break;
      case "calib.start":
        void calibRef.current?.onStart(msg);
        break;
      case "calib.cancel":
        calibRef.current?.onCancel();
        break;
      case "calib.done":
        calibRef.current?.onDone();
        break;
      case "room.closed":
        saveResume(null);
        sessionRef.current = undefined;
        clockRef.current?.stop();
        calibRef.current?.onCancel();
        setState((s) => ({
          ...s,
          status: "error",
          error: `Room closed (${msg.reason})`,
          errorCode: "ROOM_CLOSED",
          session: undefined,
          nodes: [],
        }));
        break;
      case "error":
        setState((s) => ({
          ...s,
          status: "error",
          error: msg.message,
          errorCode: msg.code,
          notice: msg.code === "FORBIDDEN" ? msg.message : s.notice,
        }));
        break;
      default:
        break;
    }
  }, []);

  useEffect(() => {
    const client = clientRef.current;

    calibRef.current = new CalibrationSession(client, () => sessionRef.current?.nodeId);
    const unsubCalib = calibRef.current.subscribe((calib) => {
      setState((s) => ({ ...s, calib }));
    });

    clockRef.current = new ClockService({
      transport: {
        sendPing: (t0) => {
          try {
            client.send({ type: "clock.ping", t0 });
          } catch {
            // not connected
          }
        },
        onPong: (handler) => {
          const off = client.onMessage((m) => {
            if (m.type === "clock.pong") {
              handler({ t0: m.t0, t1: m.t1, t2: m.t2 });
            }
          });
          (clockRef.current as unknown as { _off?: () => void })._off = off;
        },
        offPong: () => {
          (clockRef.current as unknown as { _off?: () => void })._off?.();
        },
      },
      clock: { now: () => performance.now() + performance.timeOrigin },
    });

    const unsub = client.onMessage((msg) => {
      handleServerMessage(msg as ServerMessage);
    });

    let seenDisconnect = false;
    const unsubConn = client.onConnection((connected) => {
      setState((s) => ({ ...s, serverReachable: connected }));
      if (!connected) {
        seenDisconnect = true;
        return;
      }
      if (!seenDisconnect) return;
      const resume = loadResume() ?? sessionRef.current;
      if (!resume) return;
      try {
        client.send({
          type: "room.join",
          code: resume.code,
          resumeToken: resume.resumeToken,
          joinToken: resume.joinToken,
        });
      } catch {
        // ignore
      }
    });

    void client.connect().then(() => {
      setState((s) => ({ ...s, serverReachable: true }));
    });

    return () => {
      unsub();
      unsubConn();
      unsubCalib();
      clockRef.current?.stop();
      calibRef.current?.onCancel();
    };
  }, [handleServerMessage]);

  const createRoom = useCallback(async (displayName?: string) => {
    joinStarted.current = performance.now();
    mark("create_room");
    setState((s) => ({ ...s, status: "connecting", error: undefined }));
    const client = clientRef.current;
    try {
      await client.connect();
      client.send({ type: "room.create", displayName });
    } catch {
      setState((s) => ({
        ...s,
        status: "error",
        error: "Signaling server unreachable. Retry?",
        errorCode: "UNREACHABLE",
      }));
    }
  }, []);

  const joinRoom = useCallback(
    async (opts: { code: string; joinToken?: string; displayName?: string }) => {
      joinStarted.current = performance.now();
      mark("join_tap");
      setState((s) => ({ ...s, status: "connecting", error: undefined }));
      const client = clientRef.current;
      const resume = loadResume();
      try {
        await client.connect();
        client.send({
          type: "room.join",
          code: opts.code,
          joinToken: opts.joinToken,
          resumeToken:
            resume && resume.code === opts.code ? resume.resumeToken : undefined,
          displayName: opts.displayName,
        });
      } catch {
        setState((s) => ({
          ...s,
          status: "error",
          error: "Signaling server unreachable. Retry?",
          errorCode: "UNREACHABLE",
        }));
      }
    },
    [],
  );

  const setRole = useCallback((nodeId: string, role: "controller" | "node") => {
    clientRef.current.send({ type: "role.set", nodeId, role });
  }, []);

  const setThrowAllowed = useCallback((throwAllowed: boolean) => {
    clientRef.current.send({ type: "room.permissions", throwAllowed });
  }, []);

  const leave = useCallback(() => {
    try {
      clientRef.current.send({ type: "room.leave" });
    } catch {
      // ignore
    }
    saveResume(null);
    sessionRef.current = undefined;
    clockRef.current?.stop();
    setState((s) => ({
      status: "idle",
      nodes: [],
      throwAllowed: false,
      serverReachable: clientRef.current.connected,
      calib: s.calib,
      layout: [],
      layoutTransform: { rotationRad: 0, flipX: false, flipY: false },
      surround: defaultSurround,
      latencyByNode: {},
      soundPosition: null,
      throws: [],
      metrics: {},
    }));
  }, []);

  const retryConnect = useCallback(async () => {
    setState((s) => ({ ...s, status: "connecting", error: undefined }));
    try {
      await clientRef.current.connect();
      setState((s) => ({ ...s, status: "idle", serverReachable: true }));
    } catch {
      setState((s) => ({
        ...s,
        status: "error",
        error: "Signaling server unreachable. Retry?",
        errorCode: "UNREACHABLE",
      }));
    }
  }, []);

  const api = useMemo(
    () => ({
      state,
      client: clientRef.current,
      clock: clockRef,
      createRoom,
      joinRoom,
      setRole,
      setThrowAllowed,
      leave,
      retryConnect,
      loadResume,
      getMark,
    }),
    [state, createRoom, joinRoom, setRole, setThrowAllowed, leave, retryConnect],
  );

  return api;
}
