import {
  ClockService,
  type PresenceNode,
  type Role,
  type ServerMessage,
} from "@swarm/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSignalingClient, type SignalingClient } from "../signaling/SignalingClient";

const RESUME_KEY = "swarm.resume";

export interface RoomSession {
  code: string;
  nodeId: string;
  role: Role;
  resumeToken: string;
  joinToken?: string;
}

export interface RoomState {
  status: "idle" | "connecting" | "joined" | "error";
  error?: string;
  errorCode?: string;
  session?: RoomSession;
  nodes: PresenceNode[];
  throwAllowed: boolean;
  serverReachable: boolean;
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

export function useRoom() {
  const clientRef = useRef<SignalingClient>(getSignalingClient());
  const clockRef = useRef<ClockService | null>(null);
  const [state, setState] = useState<RoomState>({
    status: "idle",
    nodes: [],
    throwAllowed: false,
    serverReachable: false,
  });

  useEffect(() => {
    const client = clientRef.current;
    void client.connect().then(() => {
      setState((s) => ({ ...s, serverReachable: true }));
    });

    const unsub = client.onMessage((msg) => {
      handleServerMessage(msg as ServerMessage);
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

    return () => {
      unsub();
      clockRef.current?.stop();
    };
  }, []);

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
        saveResume(session);
        setState((s) => ({
          ...s,
          status: "joined",
          session: { ...session, joinToken: msg.joinToken },
          error: undefined,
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
          saveResume(session);
          return {
            ...s,
            status: "joined",
            session,
            nodes: msg.nodes,
            throwAllowed: msg.throwAllowed,
            error: undefined,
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
                return {
                  ...s,
                  nodes,
                  session: { ...s.session!, role: u.role },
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
      case "room.closed":
        saveResume(null);
        clockRef.current?.stop();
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
        }));
        break;
      default:
        break;
    }
  }, []);

  const createRoom = useCallback(async (displayName?: string) => {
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
    clockRef.current?.stop();
    setState({
      status: "idle",
      nodes: [],
      throwAllowed: false,
      serverReachable: clientRef.current.connected,
    });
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
    }),
    [state, createRoom, joinRoom, setRole, setThrowAllowed, leave, retryConnect],
  );

  return api;
}
