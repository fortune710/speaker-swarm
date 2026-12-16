import { localModeReady } from "./useLocalMode";
import {
  ClockService,
  gateFromState,
  spotlightDurationMs,
  type PresenceNode,
  type Role,
  type ServerMessage,
  type SessionMetrics,
  type SurroundPresetId,
} from "@swarm/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioEngine } from "../audio/AudioEngine";
import { EnergyTap } from "../audio/EnergyTap";
import { energyBus } from "../audio/energyBus";
import { CalibrationSession, type CalibUiState } from "../audio/CalibrationSession";
import { RoomAudioSession } from "../audio/RoomAudioSession";
import { getSignalingClient, type SignalingClient } from "../signaling/SignalingClient";
import { useNodeHealth } from "./useNodeHealth";
import { mark, getMark } from "../lib/telemetry";
import { describeRoomClosed } from "../lib/localMode";
import { getLocalModeState } from "../lib/localModeStore";
import { guessSpeakerType } from "../lib/platform";
import { nativeMix } from "../lib/nativeMixSingleton";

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
  presetId: SurroundPresetId;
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
  /** Speakers holding the hand-off spotlight right now (empty when none). */
  spotlightNodeIds: string[];
  latencyByNode: Record<
    string,
    {
      measuredOutputLatencyMs: number;
      delayTrimMs: number;
      skewWarning: boolean;
      calibratedAtHostMs?: number;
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

/** Pending throw acknowledgements older than this are discarded. */
const THROW_ACK_TIMEOUT_MS = 5000;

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
  /** Set synchronously on room.joined, so a device.state right behind it is not dropped. */
  const localNodeIdRef = useRef<string | null>(null);
  const spotlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Host-clock start of the spotlight on the map, so its expiry can be re-checked once the clock syncs. */
  const spotlightStartRef = useRef<number | null>(null);
  const calibRef = useRef<CalibrationSession | null>(null);
  const audioRef = useRef<RoomAudioSession | null>(null);
  const joinStarted = useRef<number | null>(null);
  const calibStarted = useRef<number | null>(null);
  const surroundStarted = useRef<number | null>(null);
  /** Gesture awaiting its own throw.state acknowledgement. */
  const pendingThrowAck = useRef<{ throwId: string; at: number } | null>(null);
  const [state, setState] = useState<RoomState>({
    status: "idle",
    nodes: [],
    throwAllowed: false,
    serverReachable: false,
    calib: { active: false, micOn: false, sessionId: null },
    layout: [],
    layoutTransform: { rotationRad: 0, flipX: false, flipY: false },
    surround: defaultSurround,
    spotlightNodeIds: [],
    latencyByNode: {},
    soundPosition: null,
    throws: [],
    metrics: {},
  });

  useNodeHealth(clientRef.current, state.status === "joined");

  /**
   * PlaybackEngine maps host time against performance.now(), while ClockService
   * runs on performance.now() + timeOrigin. Convert the offset to that domain.
   */
  const syncHostOffset = useCallback(() => {
    const clock = clockRef.current;
    if (!clock) return;
    audioRef.current?.setHostOffsetMs(clock.localToHost(performance.timeOrigin));
  }, []);

  const handleServerMessage = useCallback((msg: ServerMessage) => {
    switch (msg.type) {
      case "room.created": {
        localNodeIdRef.current = msg.nodeId;
        const session: RoomSession = {
          code: msg.code,
          nodeId: msg.nodeId,
          role: "host",
          resumeToken: msg.resumeToken,
          joinToken: msg.joinToken,
        };
        sessionRef.current = session;
        saveResume(session);
        audioRef.current?.setLocalNodeId(session.nodeId);
        void audioRef.current?.preloadSoundboard();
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
        // Set before any later latency.state is handled (the updater below may run late).
        audioRef.current?.setLocalNodeId(msg.nodeId);
        localNodeIdRef.current = msg.nodeId;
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
          void audioRef.current?.preloadSoundboard();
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
      case "latency.state":
        audioRef.current?.onLatencyState(msg.nodes);
        setState((s) => {
          const latencyByNode = { ...s.latencyByNode };
          for (const n of msg.nodes) {
            latencyByNode[n.nodeId] = {
              measuredOutputLatencyMs: n.measuredOutputLatencyMs,
              delayTrimMs: n.delayTrimMs,
              skewWarning: n.skewWarning,
              calibratedAtHostMs: n.calibratedAtHostMs,
            };
          }
          return { ...s, latencyByNode };
        });
        break;
      case "surround.state":
        setState((s) => {
          if (msg.enabled && !s.surround.enabled) {
            surroundStarted.current = performance.now();
          } else if (!msg.enabled && s.surround.enabled && surroundStarted.current) {
            const dur = performance.now() - surroundStarted.current;
            surroundStarted.current = null;
            return {
              ...s,
              surround: {
                enabled: msg.enabled,
                presetId: msg.presetId,
                intensity: msg.intensity,
                speed: msg.speed,
                epochHostMs: msg.epochHostMs,
              },
              metrics: {
                ...s.metrics,
                surroundSessionMs: (s.metrics.surroundSessionMs ?? 0) + dur,
              },
            };
          }
          return {
            ...s,
            surround: {
              enabled: msg.enabled,
              presetId: msg.presetId,
              intensity: msg.intensity,
              speed: msg.speed,
              epochHostMs: msg.epochHostMs,
            },
          };
        });
        break;
      case "device.state":
        {
          const me = localNodeIdRef.current ?? sessionRef.current?.nodeId;
          if (me) audioRef.current?.setDeviceGate(gateFromState(me, msg.devices));
        }
        nativeMix.onDeviceState(msg.devices);
        break;
      case "spatial.frame":
        audioRef.current?.onSpatialFrame(msg.mixes);
        nativeMix.onSpatialFrame(msg.mixes);
        setState((s) => ({ ...s, soundPosition: msg.position }));
        break;
      case "spotlight.state":
        // The server only says "off" while we are attached, so expire the highlight ourselves too.
        spotlightStartRef.current = msg.active ? (msg.startedHostMs ?? null) : null;
        if (spotlightTimer.current) clearTimeout(spotlightTimer.current);
        spotlightTimer.current = msg.active
          ? setTimeout(
              () => setState((s) => ({ ...s, spotlightNodeIds: [] })),
              // Time left from the message's own start (host clock); a resend near the end is short.
              Math.max(
                0,
                // Before the first clock sample the host clock is unknown: keep the whole span.
                msg.startedHostMs !== undefined && clockRef.current && clockRef.current.quality().samples > 0
                  ? msg.startedHostMs + spotlightDurationMs() - clockRef.current.hostTimeNow()
                  : spotlightDurationMs(),
              ) + 200,
            )
          : null;
        setState((s) => ({ ...s, spotlightNodeIds: msg.active ? msg.targetNodeIds : [] }));
        break;
      case "throw.state":
        void audioRef.current?.onThrowState(msg);
        {
          const pending = pendingThrowAck.current;
          if (pending && performance.now() - pending.at > THROW_ACK_TIMEOUT_MS) {
            pendingThrowAck.current = null;
          } else if (pending && msg.alive && msg.throwId === pending.throwId) {
            const latency = performance.now() - pending.at;
            pendingThrowAck.current = null;
            setState((s) => ({
              ...s,
              metrics: { ...s.metrics, throwLatencyMs: latency },
            }));
          }
        }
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
      case "asset.load":
        void audioRef.current?.onAssetLoad(msg).then(() => {
          setState((s) => ({
            ...s,
            metrics: {
              ...s.metrics,
              timeToAudioReadyMs: joinStarted.current
                ? performance.now() - joinStarted.current
                : s.metrics.timeToAudioReadyMs,
            },
          }));
        });
        break;
      case "transport.play":
        syncHostOffset();
        void audioRef.current?.onTransportPlay(msg);
        break;
      case "transport.state":
        syncHostOffset();
        void audioRef.current?.onTransportState(msg);
        break;
      case "stream.start":
        syncHostOffset();
        void audioRef.current?.onStreamStart(msg);
        break;
      case "stream.config":
        audioRef.current?.onStreamConfig(msg);
        break;
      case "stream.stop":
        audioRef.current?.onStreamStop(msg);
        break;
      case "transport.pause":
        audioRef.current?.onTransportPause(msg);
        break;
      case "transport.seek":
        audioRef.current?.onTransportSeek(msg);
        break;
      case "calib.prepare":
        calibStarted.current = performance.now();
        void calibRef.current?.onPrepare(msg.sessionId);
        break;
      case "calib.start":
        void calibRef.current?.onStart(msg);
        break;
      case "calib.cancel":
        calibRef.current?.onCancel(msg.sessionId);
        calibStarted.current = null;
        break;
      case "calib.done":
        calibRef.current?.onDone(msg.sessionId);
        if (calibStarted.current) {
          const dur = performance.now() - calibStarted.current;
          calibStarted.current = null;
          setState((s) => ({
            ...s,
            metrics: { ...s.metrics, calibrationDurationMs: dur },
          }));
        }
        break;
      case "layout.update":
        if (calibStarted.current) {
          const dur = performance.now() - calibStarted.current;
          calibStarted.current = null;
          setState((s) => ({
            ...s,
            layout: msg.nodes,
            layoutTransform: msg.transform ?? s.layoutTransform,
            metrics: { ...s.metrics, calibrationDurationMs: dur },
          }));
          break;
        }
        setState((s) => ({
          ...s,
          layout: msg.nodes,
          layoutTransform: msg.transform ?? s.layoutTransform,
        }));
        break;
      case "room.closed":
        saveResume(null);
        sessionRef.current = undefined;
        localNodeIdRef.current = null;
        pendingThrowAck.current = null;
        clockRef.current?.stop();
        calibRef.current?.onCancel();
        audioRef.current?.stopAll();
        nativeMix.reset();
        setState((s) => ({
          ...s,
          status: "error",
          error: describeRoomClosed(msg.reason, getLocalModeState().enabled),
          errorCode: "ROOM_CLOSED",
          session: undefined,
          nodes: [],
        }));
        break;
      case "error":
        // A rejected throw (e.g. FORBIDDEN) will never be acknowledged.
        pendingThrowAck.current = null;
        if (msg.code === "FORBIDDEN" || msg.code === "BAD_MESSAGE") {
          // A rejected action (e.g. Match volumes before calibration) is not fatal: keep the room joined
          // so node health reporting continues, and show the message as a notice.
          setState((s) =>
            s.status === "joined" ? { ...s, notice: msg.message } : { ...s, status: "error", error: msg.message, errorCode: msg.code },
          );
          setTimeout(() => setState((s) => (s.notice === msg.message ? { ...s, notice: undefined } : s)), 6000);
          break;
        }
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
  }, [syncHostOffset]);

  useEffect(() => {
    const client = clientRef.current;
    audioRef.current = new RoomAudioSession(client);
    audioRef.current.onLiveNotice = (message) =>
      setState((st) => ({ ...st, notice: message }));
    let lastStatsAt = 0;
    audioRef.current.onLiveStats = (st) => {
      const id = audioRef.current?.currentLiveStreamId;
      const now = performance.now();
      if (!id || now - lastStatsAt < 2000 || !client.connected) return;
      lastStatsAt = now;
      const n = (k: string) => Math.max(0, Math.round(st.stats[k] ?? 0));
      client.send({
        type: "stream.stats",
        streamId: id,
        recommendedDelayMs: Math.min(5000, Math.max(0, st.recommendedDelayMs)),
        jitterMs: Math.max(0, st.stats.jitterMs ?? 0),
        concealed: n("concealed"),
        rebuffers: n("rebuffers"),
        queueFrames: n("queueFrames"),
      });
    };
    const unsubBinary = client.onBinary((b) => audioRef.current?.onLiveFrame(b));

    calibRef.current = new CalibrationSession(
      client,
      () => sessionRef.current?.nodeId,
      undefined,
      undefined,
      (hostMs) => clockRef.current?.hostToLocal(hostMs) ?? hostMs,
    );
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
        client.sendResume({
          type: "room.join",
          code: resume.code,
          resumeToken: resume.resumeToken,
          joinToken: resume.joinToken,
          speakerType: guessSpeakerType(navigator),
        });
      } catch {
        // ignore
      }
    });

    // After a reload a local relay may still be running: point at it before the
    // first connect, or the failed attempt would race the host's resume.
    void localModeReady()
      .then(() => client.connect())
      .then(() => {
        setState((s) => ({ ...s, serverReachable: true }));
      })
      .catch(() => undefined);

    return () => {
      unsub();
      unsubConn();
      unsubBinary();
      unsubCalib();
      clockRef.current?.stop();
      calibRef.current?.onCancel();
      audioRef.current?.dispose();
      audioRef.current = null;
    };
  }, [handleServerMessage]);

  // Energy-Reactive Surround: while the host's preset is on, report the music's loudness and
  // beats (a few numbers, never audio). Stops when the preset, the surround switch or the room goes.
  // Once the clock has synced, drop a spotlight highlight whose time is up (a catch-up that arrived
  // before the first clock sample could not work this out).
  const spotlightShown = state.spotlightNodeIds.length > 0;
  useEffect(() => {
    if (!spotlightShown) return;
    const id = setInterval(() => {
      const start = spotlightStartRef.current;
      const clock = clockRef.current;
      if (start === null || !clock || clock.quality().samples === 0) return;
      if (clock.hostTimeNow() >= start + spotlightDurationMs()) {
        setState((s) => ({ ...s, spotlightNodeIds: [] }));
      }
    }, 250);
    return () => clearInterval(id);
  }, [spotlightShown]);

  const energyOn =
    state.session?.role === "host" && state.surround.enabled && state.surround.presetId === "energy_reactive";
  useEffect(() => {
    if (!energyOn) return;
    const engine = AudioEngine.get();
    energyBus.start((m) => clientRef.current.send(m), engine.ctx.sampleRate);
    // A local file feeds the analyser; live capture feeds the bus itself, so the tap stays off then.
    const tap = new EnergyTap(engine.programTap);
    tap.start();
    return () => {
      tap.stop();
      energyBus.stop();
    };
  }, [energyOn]);

  // Keep playback host offset aligned with clock sync.
  useEffect(() => {
    syncHostOffset();
    const id = setInterval(syncHostOffset, 1000);
    return () => clearInterval(id);
  }, [syncHostOffset]);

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
          speakerType: guessSpeakerType(navigator),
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

  /** Host-only: mute, solo, rename or retype one speaker. */
  const setDevice = useCallback(
    (
      nodeId: string,
      patch: {
        muted?: boolean;
        solo?: boolean;
        displayName?: string;
        speakerType?: "phone" | "tablet" | "laptop" | "bluetooth_speaker";
      },
    ) => {
      clientRef.current.send({ type: "device.set", nodeId, ...patch });
    },
    [],
  );

  /** Host-only: even out speaker loudness using the last calibration's readings. */
  /** Measure just one speaker (a new device, or one that moved); the others stay put. */
  const calibrateDevice = useCallback((nodeId: string) => {
    clientRef.current.send({ type: "calib.single", nodeId });
  }, []);

  const normalizeVolumes = useCallback(() => {
    clientRef.current.send({ type: "device.normalize" });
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
    localNodeIdRef.current = null;
    pendingThrowAck.current = null;
    clockRef.current?.stop();
    audioRef.current?.stopAll();
    nativeMix.reset();
    setState((s) => ({
      status: "idle",
      nodes: [],
      throwAllowed: false,
      serverReachable: clientRef.current.connected,
      calib: s.calib,
      layout: [],
      layoutTransform: { rotationRad: 0, flipX: false, flipY: false },
      surround: defaultSurround,
      spotlightNodeIds: [],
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

  /**
   * Record a throw gesture. The server names the throw `${nodeId}-${hostTimeMs}`
   * from the intent, so only that throw's acknowledgement is measured.
   */
  const markThrowGesture = useCallback((hostTimeMs: number) => {
    const nodeId = sessionRef.current?.nodeId;
    pendingThrowAck.current = nodeId
      ? { throwId: `${nodeId}-${hostTimeMs}`, at: performance.now() }
      : null;
  }, []);

  /** Pass undefined to clear a previously entered measurement. */
  const setLocalizationError = useCallback((meters: number | undefined) => {
    setState((s) => ({
      ...s,
      metrics: { ...s.metrics, localizationErrorM: meters },
    }));
  }, []);

  const api = useMemo(
    () => ({
      state,
      client: clientRef.current,
      clock: clockRef,
      audio: audioRef,
      createRoom,
      joinRoom,
      setRole,
      setDevice,
      normalizeVolumes,
      calibrateDevice,
      setThrowAllowed,
      leave,
      retryConnect,
      loadResume,
      getMark,
      markThrowGesture,
      setLocalizationError,
    }),
    [
      state,
      createRoom,
      joinRoom,
      setRole,
      setDevice,
      normalizeVolumes,
      calibrateDevice,
      setThrowAllowed,
      leave,
      retryConnect,
      markThrowGesture,
      setLocalizationError,
    ],
  );

  return api;
}
