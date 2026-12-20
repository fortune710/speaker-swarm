import { ClockService } from "@swarm/core/clock";
import type { ServerMessage } from "@swarm/core/protocol";
import * as Battery from "expo-battery";
import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { AppState, Platform } from "react-native";

import { createLeaveNotification } from "@/android/leaveNotification";
import { createSyncLocks } from "@/android/syncLocks";
import { configureAudioSession } from "@/audio/session";
import { defaultSignalingUrl } from "@/config/server";
import {
  type JoinTarget,
  originForSignalingUrl,
  signalingUrlForOrigin,
} from "@/lib/joinLink";
import { acceptCreated, acceptJoined, errorRetiresPending, PendingOp } from "./pendingOp";
import { nativeBleLink, nativeLan, syncLocksNative, type NowPlaying } from "../../modules/swarm-audio";
import { BleSocket } from "@/ble/BleSocket";
import { createBleLink } from "@/ble/createBleLink";
import { createLanPrepare, lanSignalingUrl, type LanRoom } from "@/lan/lan";
import { localMode } from "@/lan/localModeStore";
import { startHostCalibration } from "@/calibration/startHostCalibration";
import { extraNowPlayingSources } from "@/nowplaying/extraSources";
import { createHostSession } from "@/host/createHostSession";
import type { HostSession } from "@/host/HostSession";
import { buildJoinLink } from "@/lib/joinLink";
import { createCalibration } from "@/calibration/createCalibration";
import type { CalibUiState, MobileCalibrationSession } from "@/calibration/MobileCalibrationSession";
import { createPlayerPort } from "@/playback/createPlayerPort";
import { KeepAlive } from "@/playback/KeepAlive";
import { realTimers } from "@/playback/timers";
import { SignalingClient } from "@/signaling/SignalingClient";

import { nowMs } from "./clock";
import { describeJoinError } from "./errors";
import { sessionFromCreated } from "./hostSession";
import { createRoomPlayback, type RoomPlayback } from "./roomPlayback";
import {
  computeNodeHealth,
  initialRoomState,
  type RoomSession,
  type RoomState,
  roomReducer,
} from "./roomReducer";

interface RoomApi {
  state: RoomState;
  join: (target: JoinTarget) => Promise<void>;
  /** Create a room on the current server and become its host. */
  createRoom: () => Promise<void>;
  leave: () => void;
  /** Join a room found on the local network (no internet needed). */
  joinLan: (room: LanRoom) => Promise<void>;
  /** Join a Bluetooth-mode room by its code over the Bluetooth data link. */
  joinBluetooth: (code: string) => Promise<void>;
  /** The host's source controller; null until this device has created a room. */
  host: HostSession | null;
  /** What the OS is playing, while the host is on system audio. Local only, never sent. */
  nowPlaying: NowPlaying | null;
  /** The invite link (QR) for the room this device hosts. */
  inviteLink: string | null;
  /** Ask every speaker to take part in a calibration run. */
  startCalibration: () => void;
  /** Calibration status: `micOn` is true only while the mic is actually capturing. */
  calibration: CalibUiState;
  /** Re-align playback with the room and restart it (after another app took the audio). */
  resumePlayback: () => void;
}

const RoomContext = createContext<RoomApi | null>(null);

export function useRoomContext(): RoomApi {
  const ctx = useContext(RoomContext);
  if (!ctx)
    throw new Error("useRoomContext must be used inside <RoomProvider>");
  return ctx;
}

/**
 * Owns the signaling connection for this device and joins rooms as a speaker node:
 * connection, presence, clock sync, node health and synchronized playback of the
 * room's audio (see `roomPlayback`).
 */
export function RoomProvider({ children }: PropsWithChildren) {
  const clientRef = useRef(new SignalingClient({ url: defaultSignalingUrl() }));
  const clockRef = useRef<ClockService | null>(null);
  const sessionRef = useRef<RoomSession | undefined>(undefined);
  /** The join or create still waiting on the network; leave() cancels it. */
  const pendingRef = useRef(new PendingOp());
  const playbackRef = useRef<RoomPlayback | null>(null);
  const keepAliveRef = useRef<KeepAlive | null>(null);
  const reportHealthRef = useRef<(() => void) | undefined>(undefined);
  const leaveRef = useRef<() => void>(() => {});
  const leaveNotificationRef = useRef(
    createLeaveNotification({
      api: Notifications as unknown as Parameters<typeof createLeaveNotification>[0]["api"],
      platform: Platform.OS,
      leave: () => leaveRef.current(),
    }),
  );
  const [state, dispatch] = useReducer(roomReducer, initialRoomState);
  const calibrationRef = useRef<MobileCalibrationSession | null>(null);
  const hostRef = useRef<HostSession | null>(null);
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [host, setHost] = useState<HostSession | null>(null);
  const [calibration, setCalibration] = useState<CalibUiState>({
    active: false,
    micOn: false,
    sessionId: null,
  });

  const getCalibration = useCallback((): MobileCalibrationSession | null => {
    if (calibrationRef.current) return calibrationRef.current;
    const clock = clockRef.current;
    if (!clock) return null;
    const session = createCalibration({
      client: clientRef.current,
      getNodeId: () => sessionRef.current?.nodeId,
      clock,
    });
    session?.subscribe(setCalibration);
    calibrationRef.current = session;
    return session;
  }, []);

  const stopPlayback = useCallback(() => {
    playbackRef.current?.dispose();
    playbackRef.current = null;
  }, []);

  const startPlayback = useCallback((roomCode: string) => {
    if (playbackRef.current) return; // resumed after a reconnect: keep the running session
    const client = clientRef.current;
    const clock = clockRef.current;
    if (!clock) return;
    void configureAudioSession();
    playbackRef.current = createRoomPlayback({
      clock,
      origin: () => originForSignalingUrl(client.getUrl()),
      send: (m) => {
        try {
          client.send(m);
        } catch {
          // not connected; the host re-sends asset state when we rejoin
        }
      },
      roomCode,
      locks: createSyncLocks({ native: syncLocksNative, platform: Platform.OS }),
      onAudioReset: () => void configureAudioSession(),
      onChange: (playback) => dispatch({ type: "playback", playback }),
      createPlayer: () => createPlayerPort({ native: true }).port,
    });
  }, []);

  const handleMessage = useCallback(
    (msg: ServerMessage) => {
      keepAliveRef.current?.touch();
      playbackRef.current?.handleMessage(msg);
      switch (msg.type) {
        case "room.joined": {
          // A reply that arrives after leave() (or for another room) must not restore the session.
          if (!acceptJoined(pendingRef.current, sessionRef.current, msg.code)) break;
          pendingRef.current.complete();
          const session: RoomSession = {
            code: msg.code,
            nodeId: msg.nodeId,
            role: msg.role,
            resumeToken: msg.resumeToken,
            joinToken: sessionRef.current?.joinToken,
          };
          sessionRef.current = session;
          dispatch({
            type: "joined",
            session,
            nodes: msg.nodes,
            throwAllowed: msg.throwAllowed,
          });
          clockRef.current?.start();
          clockRef.current?.burst();
          // After a resume the status stays "joined", so the health effect won't rerun.
          reportHealthRef.current?.();
          startPlayback(msg.code);
          keepAliveRef.current?.start();
          void leaveNotificationRef.current.show(msg.code);
          break;
        }
        case "room.created": {
          if (!acceptCreated(pendingRef.current)) break; // leave() cancelled this create
          pendingRef.current.complete();
          // The server sends the host no room.joined: this is where its session begins.
          const session = sessionFromCreated(msg);
          sessionRef.current = session;
          dispatch({ type: "hosted", session });
          clockRef.current?.start();
          clockRef.current?.burst();
          reportHealthRef.current?.();
          keepAliveRef.current?.start();
          void leaveNotificationRef.current.show(msg.code);
          const clock = clockRef.current;
          const origin = originForSignalingUrl(clientRef.current.getUrl());
          if (clock && origin) {
            hostRef.current?.dispose();
            hostRef.current = createHostSession({
              client: clientRef.current,
              clock,
              origin,
              room: { code: session.code, nodeId: session.nodeId, resumeToken: session.resumeToken },
              onNowPlaying: setNowPlaying,
              extraNowPlaying: extraNowPlayingSources(),
            });
            setHost(hostRef.current);
          }
          break;
        }
        case "presence.update":
          dispatch({ type: "presence", nodes: msg.nodes });
          break;
        case "presence.delta":
          dispatch({
            type: "presenceDelta",
            added: msg.added,
            updated: msg.updated,
            removed: msg.removed,
          });
          break;
        case "room.permissions":
          dispatch({ type: "permissions", throwAllowed: msg.throwAllowed });
          break;
        case "calib.prepare": {
          const calib = getCalibration();
          if (calib) void calib.onPrepare(msg.sessionId);
          else
            clientRef.current.send({
              type: "calib.ready",
              sessionId: msg.sessionId,
              mic: "error",
              constraintsHonored: false,
            });
          break;
        }
        case "calib.start":
          void calibrationRef.current?.onStart(msg);
          break;
        case "calib.cancel":
          calibrationRef.current?.onCancel(msg.sessionId);
          break;
        case "calib.done":
          calibrationRef.current?.onDone(msg.sessionId);
          break;
        case "room.closed":
          hostRef.current?.dispose();
          hostRef.current = null;
          setHost(null);
          calibrationRef.current?.onBackground();
          sessionRef.current = undefined;
          stopPlayback();
          keepAliveRef.current?.stop();
          void leaveNotificationRef.current.hide();
          clockRef.current?.stop();
          dispatch({ type: "closed", reason: msg.reason });
          break;
        case "error": {
          if (errorRetiresPending(msg.code)) pendingRef.current.complete(); // the server answered: a later disconnect has nothing to fail
          const error = describeJoinError(msg.code, msg.message);
          const fatal = msg.code === "ROOM_NOT_FOUND" || msg.code === "ROOM_EXPIRED";
          if (fatal && sessionRef.current) {
            // A resume was refused: the room is gone, so tear everything down.
            sessionRef.current = undefined;
            stopPlayback();
            keepAliveRef.current?.stop();
            void leaveNotificationRef.current.hide();
            clockRef.current?.stop();
            dispatch({ type: "rejected", error });
          } else {
            dispatch({ type: "failed", error });
          }
          break;
        }
      }
    },
    [getCalibration, startPlayback, stopPlayback],
  );

  useEffect(() => {
    const client = clientRef.current;
    const offPong = { current: undefined as (() => void) | undefined };

    clockRef.current = new ClockService({
      transport: {
        sendPing: (t0) => {
          try {
            client.send({ type: "clock.ping", t0 });
          } catch {
            // not connected; the next tick retries
          }
        },
        onPong: (handler) => {
          offPong.current = client.onMessage((m) => {
            if (m.type === "clock.pong")
              handler({ t0: m.t0, t1: m.t1, t2: m.t2 });
          });
        },
        offPong: () => offPong.current?.(),
      },
      clock: { now: nowMs },
    });

    // A phone in a pocket can lose its socket without being told: replace it after 20 s of silence.
    keepAliveRef.current = new KeepAlive({
      timers: realTimers,
      now: nowMs,
      onStale: () => client.forceReconnect(),
    });

    const unsubMessage = client.onMessage((m) =>
      handleMessage(m as ServerMessage),
    );

    let seenDisconnect = false;
    const unsubConnection = client.onConnection((connected) => {
      dispatch({ type: "reachable", reachable: connected });
      if (!connected) {
        seenDisconnect = true;
        // No pongs while offline; room.joined restarts sampling after the resume.
        clockRef.current?.stop();
        // A join still waiting for room.joined has no resume token, so nothing can
        // recover it: fail it so the user can retry instead of waiting forever.
        const hadJoin = sessionRef.current && !sessionRef.current.resumeToken;
        // A room.create sent but not yet answered has no session either: fail it too.
        const hadCreate = pendingRef.current.cancel();
        if (hadJoin || hadCreate) {
          sessionRef.current = undefined;
          dispatch({ type: "failed", error: describeJoinError("UNREACHABLE") });
        }
        return;
      }
      // Reconnected mid-session: rejoin with the resume token so the host keeps our slot.
      const resume = sessionRef.current;
      if (seenDisconnect && resume?.resumeToken) {
        try {
          client.send({
            type: "room.join",
            code: resume.code,
            joinToken: resume.joinToken,
            resumeToken: resume.resumeToken,
            displayName: Device.deviceName ?? Device.modelName ?? undefined,
          });
        } catch {
          // the next reconnect tries again
        }
      }
    });

    // Refresh the clock readout while joined.
    const clockTimer = setInterval(() => {
      playbackRef.current?.notifyClock();
      const q = clockRef.current?.quality();
      if (!q || q.samples === 0) return;
      dispatch({
        type: "clock",
        clock: {
          offsetMs: q.offsetMs,
          medianRttMs: q.medianRttMs,
          samples: q.samples,
        },
      });
    }, 1000);

    return () => {
      clearInterval(clockTimer);
      unsubMessage();
      unsubConnection();
      stopPlayback();
      keepAliveRef.current?.stop();
      void leaveNotificationRef.current.hide();
      clockRef.current?.stop();
      client.close();
    };
  }, [handleMessage, stopPlayback]);

  // Node health (DEF-206): degraded while backgrounded, low_battery near empty.
  useEffect(() => {
    if (state.status !== "joined") return;
    const client = clientRef.current;
    let level: number | undefined;

    const report = () => {
      const health = computeNodeHealth({
        visible: AppState.currentState === "active",
        batteryLevel: level,
      });
      try {
        client.send({ type: "node.health", ...health });
      } catch {
        // not connected
      }
    };

    reportHealthRef.current = report;
    const appState = AppState.addEventListener("change", report);
    const battery = Battery.addBatteryLevelListener(({ batteryLevel }) => {
      level = batteryLevel >= 0 ? batteryLevel : undefined;
      report();
    });
    void Battery.getBatteryLevelAsync().then((l) => {
      level = l >= 0 ? l : undefined;
      report();
    });

    return () => {
      reportHealthRef.current = undefined;
      appState.remove();
      battery.remove();
    };
  }, [state.status]);

  // Coming back to the foreground: refresh the clock estimate right away (timers may have been throttled).
  useEffect(() => {
    if (state.status !== "joined") return;
    const sub = AppState.addEventListener("change", (next) => {
      // The mic is for calibration only: never keep it running once the app leaves the foreground.
      if (next !== "active") calibrationRef.current?.onBackground();
      if (next !== "active") return;
      clockRef.current?.burst();
      playbackRef.current?.notifyClock();
    });
    return () => sub.remove();
  }, [state.status]);

  const join = useCallback(async (target: JoinTarget, opts?: { keepTransport?: boolean }) => {
    const client = clientRef.current;
    dispatch({ type: "connecting" });
    sessionRef.current = undefined;
    if (!opts?.keepTransport) {
      // Back to WebSockets, and off a Bluetooth address left over from an earlier join.
      client.setSocketFactory(null);
      const fallback = defaultSignalingUrl();
      if (client.getUrl()?.startsWith("ble://") && !target.origin && fallback) client.setUrl(fallback);
    }

    // setUrl() closes the old socket, whose disconnect handler cancels any pending op, so begin after it.
    if (target.origin) client.setUrl(signalingUrlForOrigin(target.origin));
    const op = pendingRef.current.begin();
    client.setGuard(localMode.guard());
    if (target.origin) {
      client.setPrepare(undefined);
      client.setUrl(signalingUrlForOrigin(target.origin));
    }
    try {
      await client.connect();
      if (!pendingRef.current.isCurrent(op)) return; // the user left while connecting
      client.send({
        type: "room.join",
        code: target.code,
        joinToken: target.joinToken,
        displayName: Device.deviceName ?? Device.modelName ?? undefined,
      });
      // Remember the token for resume; the session itself is created on room.joined.
      sessionRef.current = {
        code: target.code,
        nodeId: "",
        role: "node",
        resumeToken: "",
        joinToken: target.joinToken,
      };
    } catch {
      if (pendingRef.current.isCurrent(op)) dispatch({ type: "failed", error: describeJoinError("UNREACHABLE") });
    }
  }, []);

  const joinLan = useCallback(
    async (room: LanRoom) => {
      const client = clientRef.current;
      client.setPrepare(
        createLanPrepare(room, async (h, p, fp) => {
          if (!nativeLan) throw new Error("This build cannot trust a local relay's certificate.");
          await nativeLan.pin(h, p, fp);
        }),
      );
      client.setUrl(lanSignalingUrl(room));
      await join({ code: room.code });
    },
    [join],
  );

  const joinBluetooth = useCallback(
    async (code: string) => {
      const client = clientRef.current;
      const port = createBleLink(nativeBleLink);
      if (!port) {
        dispatch({ type: "failed", error: "This build cannot use the Bluetooth link." });
        return;
      }
      client.setPrepare(undefined);
      client.setSocketFactory((url) => new BleSocket(url, port));
      client.setUrl(`ble://${code}`);
      await join({ code }, { keepTransport: true });
    },
    [join],
  );

  const createRoom = useCallback(async () => {
    const client = clientRef.current;
    client.setGuard(localMode.guard());
    dispatch({ type: "connecting" });
    sessionRef.current = undefined;
    const op = pendingRef.current.begin();
    try {
      await client.connect();
      if (!pendingRef.current.isCurrent(op)) return; // the user left while connecting
      client.send({
        type: "room.create",
        displayName: Device.deviceName ?? Device.modelName ?? undefined,
      });
    } catch {
      if (pendingRef.current.isCurrent(op)) dispatch({ type: "failed", error: describeJoinError("UNREACHABLE") });
    }
  }, []);

  const leave = useCallback(() => {
    pendingRef.current.cancel();
    try {
      clientRef.current.send({ type: "room.leave" });
    } catch {
      // already disconnected
    }
    sessionRef.current = undefined;
    hostRef.current?.dispose();
    hostRef.current = null;
    setHost(null);
    stopPlayback();
    keepAliveRef.current?.stop();
    void leaveNotificationRef.current.hide();
    clockRef.current?.stop();
    dispatch({ type: "left" });
  }, [stopPlayback]);

  useEffect(() => {
    leaveRef.current = leave;
  }, [leave]);

  useEffect(() => {
    if (state.status !== "joined") calibrationRef.current?.onBackground();
  }, [state.status]);

  const inviteLink = useMemo(() => {
    const session = state.session;
    const origin = originForSignalingUrl(clientRef.current.getUrl());
    if (!host || !session || !origin) return null;
    try {
      return buildJoinLink({ origin, code: session.code, joinToken: session.joinToken });
    } catch {
      return null;
    }
  }, [host, state.session]);

  const startCalibration = useCallback(() => {
    const clock = clockRef.current;
    if (!clock) return;
    startHostCalibration({
      send: (m) => clientRef.current.send(m as never),
      nodeIds: state.nodes.map((n) => n.nodeId),
      hostNowMs: () => clock.hostTimeNow(),
      timers: realTimers,
      newId: () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    });
  }, [state.nodes]);

  const resumePlayback = useCallback(() => playbackRef.current?.resync(), []);

  const api = useMemo(
    () => ({ state, calibration, host, nowPlaying, inviteLink, startCalibration, join, joinLan, joinBluetooth, createRoom, leave, resumePlayback }),
    [state, calibration, host, nowPlaying, inviteLink, startCalibration, join, joinLan, joinBluetooth, createRoom, leave, resumePlayback],
  );
  return <RoomContext.Provider value={api}>{children}</RoomContext.Provider>;
}
