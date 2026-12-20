import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { can, assertNoRawAudio, type SessionMetrics } from "@swarm/core";
import { RoomMap } from "../components/RoomMap";
import { MapHint } from "../layout/MapHint";
import { type ArtworkVariant } from "../components/ui/Artwork";
import { RoomNotFound } from "../components/RoomNotFound";
import { Button } from "../components/ui/Button";
import { PanelCard } from "../components/ui/PanelCard";
import { useRoomContext } from "../hooks/RoomProvider";
import { useShareRoom } from "../hooks/useShareRoom";
import { useConnectionMode } from "../hooks/useConnectionMode";
import { btLinkStart, btLinkStop } from "../lib/tauriBridge";
import { localModeReady, useLocalMode } from "../hooks/useLocalMode";
import { RoomSettingsDialog } from "../layout/RoomSettings";
import { CloseRoomDialog } from "../layout/CloseRoomDialog";
import { useNowPlaying } from "../hooks/useNowPlaying";
import { usePlatform } from "../hooks/usePlatform";
import { useTauriRuntime } from "../hooks/useTauriRuntime";
import { nowPlayingControl } from "../lib/tauriBridge";
import { canUseNowPlaying, footerTrack, transportHandlers, transportState } from "../lib/nowPlaying";
import { cloudBase } from "../lib/cloud";
import { buildJoinUrl } from "../lib/localMode";
import { useFavorites } from "../lib/hooks/useFavorites";
import {
  advanceTo,
  backTo,
  DEFAULT_REPEAT,
  nextRepeat,
  pickAfterEnd,
  pickNext,
  resolvePrev,
  transportAvailability,
  type PlaylistState,
  type RepeatMode,
  type TrackEntry,
} from "../lib/playlist";
import { buildCalibrationSchedule } from "../audio/calibration";
import {
  SOUNDBOARD_IDS,
  buildDemoWav,
  buildSoundboardWav,
  type DemoId,
} from "../audio/demoAssets";
import { AudioEngine } from "../audio/AudioEngine";
import { PROTOCOL_VERSION } from "@swarm/core";
import { WorkspaceShell } from "../layout/WorkspaceShell";
import { Sidebar, type WorkspaceNavId } from "../layout/Sidebar";
import { RoomHeader, type StageMode } from "../layout/RoomHeader";
import { DemoPackStrip } from "../layout/DemoPackStrip";
import { SurroundCard } from "../layout/SurroundCard";
import { SpeakersCard, countBluetoothBridges } from "../layout/SpeakersCard";
import { BT_BRIDGE_MS, deviceKindFor } from "../layout/SpeakerRow";
import { useToast } from "../hooks/toastContext";
import { newDevicesToOffer } from "../lib/newDevices";
import { endpointNodeId, measurementOutcome, missingMicMessage } from "../lib/endpointCalibration";
import { getOwnedEndpoints } from "../lib/ownedEndpoints";
import { guessSpeakerType } from "../lib/platform";
import { BluetoothSpeakers } from "../layout/BluetoothSpeakers";
import { useBluetoothSpeakers } from "../hooks/useBluetoothSpeakers";
import { canUseNativeOutput } from "../lib/nativeOutput";
import { TransportBar } from "../layout/TransportBar";
import { MapFrame } from "../layout/MapOverlays";
import { LiveHostSession, type LiveHostState } from "../audio/LiveHostSession";
import { SettingsView } from "../layout/settings/SettingsView";

const DEMO_ART: Record<string, ArtworkVariant> = {
  flying_bee: "bee",
  rolling_thunder: "thunder",
  ping_pong: "ping",
  local: "hall",
};

const DEMO_TRACKS: TrackEntry[] = [
  { id: "flying_bee", kind: "demo", demoId: "flying_bee", title: "Flying Bee", subtitle: "60-second demo pack", artwork: "bee", durationMs: 2000 },
  { id: "rolling_thunder", kind: "demo", demoId: "rolling_thunder", title: "Rolling Thunder", subtitle: "60-second demo pack", artwork: "thunder", durationMs: 3000 },
  { id: "ping_pong", kind: "demo", demoId: "ping_pong", title: "Ping-Pong", subtitle: "60-second demo pack", artwork: "ping", durationMs: 250 },
];

export function HostLobby() {
  const { code: routeCode } = useParams();
  const navigate = useNavigate();
  const {
    state,
    setRole,
    setDevice,
    normalizeVolumes,
    calibrateDevice,
    setThrowAllowed,
    client,
    clock,
    createRoom,
    markThrowGesture,
    setLocalizationError,
    leave,
  } = useRoomContext();
  const [copied, setCopied] = useState(false);
  const liveRef = useRef<LiveHostSession | null>(null);
  const [liveState, setLiveState] = useState<LiveHostState>({
    live: false,
    source: null,
    playoutDelayMs: 250,
    level: 0,
  });
  // Owned here, above the Settings switch, so opening Settings does not stop the speakers.
  const isTauri = useTauriRuntime();
  const { os: hostOs } = usePlatform();
  const btSpeakers = useBluetoothSpeakers(
    canUseNativeOutput({ isTauri, os: hostOs }),
    client,
    liveState.playoutDelayMs,
  );
  useEffect(() => {
    const live = new LiveHostSession(client);
    live.hostNowMs = () => performance.now() + (clock.current?.localToHost(performance.timeOrigin) ?? 0);
    liveRef.current = live;
    const off = live.subscribe(setLiveState);
    return () => {
      off();
      live.dispose();
      liveRef.current = null;
    };
  }, [client, clock]);
  // True when this page has no session to resume for its room code.
  const [noSavedSession, setNoSavedSession] = useState(false);
  const [micBanner, setMicBanner] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [selectedThrowSound, setSelectedThrowSound] = useState("click");
  const [skipCalib, setSkipCalib] = useState(false);
  const [currentAssetId, setCurrentAssetId] = useState<string | null>(null);
  const [trackTitle, setTrackTitle] = useState("No track loaded");
  const [trackSubtitle, setTrackSubtitle] = useState("Pick a demo or upload audio");
  const [artwork, setArtwork] = useState<ArtworkVariant>("hall");
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [uploads, setUploads] = useState<TrackEntry[]>([]);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>(DEFAULT_REPEAT);
  const [currentTrackId, setCurrentTrackId] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const favorites = useFavorites();
  const onTrackEndedRef = useRef<() => void>(() => undefined);
  const [mode, setMode] = useState<StageMode>("static");
  const [activeNav, setActiveNav] = useState<WorkspaceNavId>("room");
  const [showSoundboard, setShowSoundboard] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const playStartedAt = useRef<number | null>(null);
  const sessionMetrics = state.metrics;

  const session = state.session;
  const code = session?.code ?? routeCode ?? "";
  const joinToken = session?.joinToken ?? "";

  const local = useLocalMode();
  const connection = useConnectionMode();
  const [roomSettingsOpen, setRoomSettingsOpen] = useState(false);
  const [closeRoomOpen, setCloseRoomOpen] = useState(false);
  const systemAudioLive = liveState.live && liveState.source === "system-audio";
  const osNow = useNowPlaying(canUseNowPlaying({ isTauri, os: hostOs }) && systemAudioLive);
  const footer = footerTrack({
    os: osNow,
    own: { title: trackTitle, subtitle: trackSubtitle },
    systemAudioLive,
  });
  const joinUrl = useMemo(
    () =>
      buildJoinUrl({
        code,
        joinToken,
        localMode: local.enabled,
        relayOrigin: local.relayOrigin,
        locationOrigin: cloudBase().httpOrigin,
      }),
    [code, joinToken, local.enabled, local.relayOrigin],
  );
  // Same address the QR and copy use, without the join token.
  const joinDisplay = useMemo(() => {
    const u = new URL(joinUrl);
    return `${u.host}/join?c=${code}`;
  }, [joinUrl, code]);
  // The relay carries signaling and live audio only, not uploaded files.
  const assetsUnavailable = local.enabled;
  const LOCAL_ASSETS_NOTE = "Uploads and demo tracks need the cloud server. In local-network mode, stream live audio instead.";

  /** The relay stops with its room, so a new room needs a fresh one first. */
  const [recovering, setRecovering] = useState(false);
  const recoveringRef = useRef(false);
  async function createRoomAgain() {
    // Held from the click until createRoom() takes over, so overlapping
    // clicks cannot send two room.create requests while the relay starts.
    if (recoveringRef.current) return;
    recoveringRef.current = true;
    setRecovering(true);
    try {
      if (await local.ensureRelay()) await createRoom();
    } finally {
      recoveringRef.current = false;
      setRecovering(false);
    }
  }

  useEffect(() => {
    if (session || !code) return;
    let cancelled = false;
    const resume = sessionStorage.getItem("swarm.resume");
    if (!resume) {
      setNoSavedSession(true);
      return;
    }
    try {
      const parsed = JSON.parse(resume) as {
        code: string;
        resumeToken: string;
        joinToken?: string;
      };
      if (parsed.code !== code) {
        setNoSavedSession(true);
        return;
      }
      // After a reload, point signaling back at a still-running relay first.
      void localModeReady().then(() => client.connect()).then(() => {
        if (cancelled) return;
        client.sendResume({
          type: "room.join",
          code: parsed.code,
          resumeToken: parsed.resumeToken,
          joinToken: parsed.joinToken,
          speakerType: guessSpeakerType(navigator),
        });
      });
    } catch {
      setNoSavedSession(true);
    }
    return () => {
      cancelled = true;
    };
  }, [session, code, client]);

  // A new room created from the not-found page gets a new code: follow it.
  useEffect(() => {
    if (session?.role === "host" && routeCode && session.code !== routeCode) {
      navigate(`/host/${session.code}`, { replace: true });
    }
  }, [session, routeCode, navigate]);

  const isHost = session?.role === "host";
  // The desktop app plays what the computer plays, so demo sounds and file uploads are not offered there.
  const desktopApp = canUseNowPlaying({ isTauri, os: hostOs });
  // On desktop, capturing system audio is the default source: start it once, when the host is ready.
  const autoCaptureTried = useRef(false);
  useEffect(() => {
    if (!desktopApp || !isHost || !liveState.nativeAvailable || liveState.live || autoCaptureTried.current) return;
    autoCaptureTried.current = true;
    void liveRef.current?.startNative();
  }, [desktopApp, isHost, liveState.nativeAvailable, liveState.live]);

  useEffect(() => {
    if (!playing || durationMs <= 0) return;
    const id = window.setInterval(() => {
      if (playStartedAt.current == null) return;
      const elapsed = performance.now() - playStartedAt.current;
      setPositionMs(Math.min(durationMs, elapsed));
      if (elapsed >= durationMs) {
        setPlaying(false);
        playStartedAt.current = null;
        onTrackEndedRef.current();
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [playing, durationMs]);

  async function copyLink() {
    await navigator.clipboard.writeText(joinUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const shareRoom = useShareRoom({
    title: "Join Swarm",
    url: joinUrl,
    onCopy: () => void copyLink(),
  });

  const { showToast } = useToast();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  // A Bluetooth-mode room is also served over the Bluetooth link while it runs.
  useEffect(() => {
    if (connection.mode !== "bluetooth" || !code) return;
    btLinkStart(code).catch((e: unknown) => {
      console.warn("Bluetooth link did not start:", e);
      showToastRef.current({
        status: "error",
        title: "Bluetooth is not advertising",
        description: `Phones will not find this room over Bluetooth. ${String(e)}`,
        duration: 12_000,
      });
    });
    return () => void btLinkStop().catch(() => undefined);
  }, [connection.mode, code]);
  // A device that joins an already-calibrated room can be placed on its own, in about a second.
  const seenNodes = useRef(state.nodes);
  useEffect(() => {
    const offers = newDevicesToOffer(seenNodes.current, state.nodes, state.layout);
    seenNodes.current = state.nodes;
    if (!isHost) return;
    for (const id of offers) {
      const name = state.nodes.find((n) => n.nodeId === id)?.displayName ?? "A new device";
      showToast({
        status: "info",
        title: "New device — calibrate?",
        description: `${name} joined. Measure just this one so it lands in the right spot on the map.`,
        duration: 12_000,
        action: { label: "Calibrate", onClick: () => calibrateDevice(id) },
      });
    }
  }, [state.nodes, state.layout, isHost, showToast, calibrateDevice]);
  const latencyStamps = useRef<Record<string, number | undefined>>({});
  latencyStamps.current = Object.fromEntries(
    Object.entries(state.latencyByNode).map(([id, l]) => [id, l.calibratedAtHostMs]),
  );

  function startCalibration() {
    if (!isHost || !can("host", "calib.start")) return;
    const nodeIds = state.nodes.map((n) => n.nodeId);
    const hostNow = clock.current?.hostTimeNow() ?? Date.now();
    const sessionId = crypto.randomUUID();
    const { schedule, chirpSpec } = buildCalibrationSchedule(nodeIds, hostNow, {
      reps: 1,
    });
    // Speakers the desktop app drives have no mic: tell the host if nobody heard them.
    const owned = [...getOwnedEndpoints()];
    if (owned.length > 0) {
      const before = { ...latencyStamps.current };
      const lastSlot = schedule.reduce((m, s) => Math.max(m, s.hostTimeMs), hostNow);
      setTimeout(() => {
        const { missing } = measurementOutcome(owned, before, latencyStamps.current);
        if (missing.length === 0) return;
        const names = missing.map(
          (id) => state.nodes.find((n) => n.nodeId === endpointNodeId(id))?.displayName ?? id,
        );
        showToast({
          status: "error",
          title: "Couldn't measure a Bluetooth speaker",
          description: missingMicMessage(names),
        });
      }, Math.max(0, lastSlot - hostNow) + 3500);
    }
    client.send({ type: "calib.prepare", sessionId });
    setTimeout(() => {
      client.send({
        type: "calib.start",
        sessionId,
        schedule,
        chirpSpec,
        reps: 1,
      });
    }, 400);
    void PROTOCOL_VERSION;
  }

  function placeManualGrid() {
    if (!isHost) return;
    const nodes = state.nodes;
    const cols = Math.ceil(Math.sqrt(nodes.length));
    nodes.forEach((n, i) => {
      const x = (i % cols) * 1.5;
      const y = Math.floor(i / cols) * 1.5;
      client.send({
        type: "layout.override",
        nodeId: n.nodeId,
        position: { x, y },
      });
    });
    setSkipCalib(true);
  }

  async function uploadLocalFile(file: File) {
    setFileError(null);
    if (assetsUnavailable) {
      setFileError(LOCAL_ASSETS_NOTE);
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setFileError("File exceeds 50 MB budget");
      return;
    }
    const okTypes = [
      "audio/mpeg",
      "audio/mp3",
      "audio/wav",
      "audio/wave",
      "audio/x-wav",
      "audio/flac",
      "audio/x-flac",
    ];
    const ext = file.name.split(".").pop()?.toLowerCase();
    const mimeOk =
      okTypes.includes(file.type) ||
      ext === "mp3" ||
      ext === "wav" ||
      ext === "flac";
    if (!mimeOk) {
      setFileError("Unsupported format — use MP3, WAV, or FLAC");
      return;
    }

    try {
      const ab = await file.arrayBuffer();
      const ctx = new AudioContext();
      let decoded: AudioBuffer;
      try {
        decoded = await ctx.decodeAudioData(ab.slice(0));
      } catch {
        setFileError(
          `Cannot decode ${file.name} in this browser. Try WAV PCM fallback.`,
        );
        await ctx.close();
        return;
      }
      await ctx.close();

      const body = new Blob([ab], { type: file.type || "application/octet-stream" });
      const res = await fetch(`/rooms/${code}/assets?name=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: {
          "content-type": file.type || "application/octet-stream",
          "x-swarm-node-id": session?.nodeId ?? "",
          "x-swarm-resume-token": session?.resumeToken ?? "",
        },
        body,
      });
      if (!res.ok) {
        setFileError(`Upload failed (${res.status})`);
        return;
      }
      const json = (await res.json()) as { assetId: string };
      setCurrentAssetId(json.assetId);
      setTrackTitle(file.name);
      setTrackSubtitle("Local upload");
      setArtwork("hall");
      const entry: TrackEntry = {
        id: json.assetId,
        kind: "upload",
        assetId: json.assetId,
        title: file.name,
        subtitle: "Local upload",
        artwork: "hall",
        durationMs: decoded.duration * 1000,
      };
      setUploads((u) => [...u, entry]);
      moveTo(entry.id);
      // Keep loaded-asset metadata separate from active transport: only refresh
      // duration/position UI when nothing is currently playing.
      if (!playing) {
        setDurationMs(decoded.duration * 1000);
        setPositionMs(0);
      } else {
        setDurationMs(decoded.duration * 1000);
      }
    } catch (e) {
      setFileError(e instanceof Error ? e.message : "Upload failed");
    }
  }

  function playCurrentAsset(fromMs = 0, assetId: string | null = currentAssetId) {
    if (!isHost || !assetId) return;
    const startMs = Math.max(0, fromMs);
    const hostTimeMs = (clock.current?.hostTimeNow() ?? Date.now()) + 500;
    client.send({
      type: "transport.play",
      assetId,
      hostTimeMs,
      positionMs: startMs,
    });
    playStartedAt.current = performance.now() + 500 - startMs;
    setPositionMs(startMs);
    setPlaying(true);
  }

  function pauseTransport() {
    if (!isHost) return;
    const hostTimeMs = clock.current?.hostTimeNow() ?? Date.now();
    client.send({
      type: "transport.pause",
      hostTimeMs,
      positionMs,
    });
    setPlaying(false);
    playStartedAt.current = null;
  }

  function seekTransport(ms: number) {
    if (!isHost || !currentAssetId) return;
    const hostTimeMs = (clock.current?.hostTimeNow() ?? Date.now()) + 200;
    client.send({
      type: "transport.seek",
      hostTimeMs,
      positionMs: ms,
    });
    setPositionMs(ms);
    if (playing) {
      playStartedAt.current = performance.now() - ms;
    }
  }

  const queue = useMemo(() => [...DEMO_TRACKS, ...uploads], [uploads]);
  const playlist: PlaylistState = {
    ids: queue.map((t) => t.id),
    currentId: currentTrackId,
    history,
    shuffle,
    repeat,
  };
  const avail = transportAvailability(playlist, isHost);
  const currentTrack = queue.find((t) => t.id === currentTrackId) ?? null;

  /** Makes `id` the current track, remembering the one we leave. */
  function moveTo(id: string) {
    const next = advanceTo(playlist, id);
    setCurrentTrackId(next.currentId);
    setHistory(next.history);
  }

  function startTrack(entry: TrackEntry) {
    if (entry.kind === "demo" && entry.demoId) void playDemo(entry.demoId, false);
    else if (entry.assetId) {
      setCurrentAssetId(entry.assetId);
      setTrackTitle(entry.title);
      setTrackSubtitle(entry.subtitle);
      setArtwork(entry.artwork);
      setDurationMs(entry.durationMs);
      playCurrentAsset(0, entry.assetId);
    }
  }

  function playTrackId(id: string | null, back = false) {
    const entry = id === null ? undefined : queue.find((t) => t.id === id);
    if (!entry) return false;
    if (back) {
      const s = backTo(playlist, entry.id);
      setCurrentTrackId(s.currentId);
      setHistory(s.history);
    } else {
      moveTo(entry.id);
    }
    startTrack(entry);
    return true;
  }

  function nextTrack() {
    if (!isHost) return;
    playTrackId(pickNext(playlist));
  }

  function prevTrack() {
    if (!isHost) return;
    const action = resolvePrev(playlist, positionMs);
    if (action.kind === "track" && playTrackId(action.id, true)) return;
    // Nowhere to go back to: play this track again from the start.
    if (playing) seekTransport(0);
    else playCurrentAsset(0);
  }

  // The 200ms ticker calls this when a track finishes on its own.
  onTrackEndedRef.current = () => {
    if (!isHost) return;
    playTrackId(pickAfterEnd(playlist));
  };

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    AudioEngine.get().setUserVolume(next ? 0 : volume);
  }

  async function playDemo(demoId: DemoId, track = true) {
    if (!isHost || !can("host", "demo.play") || assetsUnavailable) return;
    if (track) moveTo(demoId);
    const wav = buildDemoWav(demoId);
    const res = await fetch(`/rooms/${code}/assets?name=${wav.name}`, {
      method: "POST",
      headers: {
        "content-type": wav.mime,
        "x-swarm-node-id": session?.nodeId ?? "",
        "x-swarm-resume-token": session?.resumeToken ?? "",
      },
      body: wav.buffer,
    });
    if (!res.ok) {
      setFileError(`Demo upload failed (${res.status})`);
      return;
    }
    const json = (await res.json()) as { assetId: string; url?: string };
    setCurrentAssetId(json.assetId);
    setTrackTitle(
      demoId === "flying_bee"
        ? "Flying Bee"
        : demoId === "rolling_thunder"
          ? "Rolling Thunder"
          : "Ping-Pong",
    );
    setTrackSubtitle("60-second demo pack");
    setArtwork(DEMO_ART[demoId] ?? "hall");
    setDurationMs(demoId === "rolling_thunder" ? 3000 : demoId === "ping_pong" ? 250 : 2000);
    client.send({ type: "demo.play", demoId });
    const hostTimeMs = (clock.current?.hostTimeNow() ?? Date.now()) + 500;
    setTimeout(() => {
      client.send({
        type: "transport.play",
        assetId: json.assetId,
        hostTimeMs,
        positionMs: 0,
      });
      playStartedAt.current = performance.now();
      setPositionMs(0);
      setPlaying(true);
    }, 400);
  }

  function exportMetrics() {
    const payload: SessionMetrics = {
      ...sessionMetrics,
      notes: ["local opt-in telemetry; no raw mic audio"],
    };
    assertNoRawAudio(payload);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `swarm-metrics-${code}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function applyMode(next: StageMode) {
    setMode(next);
    if (!isHost) return;
    if (next === "surround") {
      client.send({ type: "surround.set", enabled: true });
      if (!state.throwAllowed) setThrowAllowed(false);
    } else if (next === "throw") {
      client.send({ type: "surround.set", enabled: false });
      setThrowAllowed(true);
    } else {
      client.send({ type: "surround.set", enabled: false });
    }
  }

  function scrollToPanel(id: WorkspaceNavId) {
    const wasSettings = activeNav === "settings";
    setActiveNav(id);
    // Settings is its own view; there is nothing to scroll to.
    if (id === "settings") return;
    const map: Record<Exclude<WorkspaceNavId, "settings">, string> = {
      room: "panel-room",
      demo: "panel-demo",
      sources: "panel-sources",
      devices: "panel-devices",
    };
    const scroll = () =>
      document.getElementById(map[id])?.scrollIntoView({ behavior: "smooth", block: "start" });
    // Leaving Settings remounts the room view first, so wait for it.
    if (wasSettings) setTimeout(scroll, 0);
    else scroll();
  }

  useEffect(() => {
    setMicBanner(state.calib.micOn);
  }, [state.calib.micOn]);

  useEffect(() => {
    if (state.surround.enabled) setMode("surround");
    else if (state.throwAllowed) setMode("throw");
    else setMode("static");
  }, [state.surround.enabled, state.throwAllowed]);

  const mapDevices = state.nodes.map((n) => {
    const layout = state.layout.find((l) => l.nodeId === n.nodeId);
    const lat = state.latencyByNode[n.nodeId];
    const isBt = (lat?.measuredOutputLatencyMs ?? 0) >= BT_BRIDGE_MS;
    return {
      nodeId: n.nodeId,
      label: n.displayName ?? n.nodeId.slice(0, 8),
      role: n.role,
      x: layout?.position.x ?? Math.random() * 0.01,
      y: layout?.position.y ?? Math.random() * 0.01,
      uncertaintyM: layout?.uncertaintyM,
      calibrated: layout?.calibrated ?? n.calibrated,
      health: n.health,
      skewWarning: lat?.skewWarning ?? n.skewWarning,
      kind: deviceKindFor(n, isBt),
      bluetooth: isBt,
    };
  });

  const sounds = [
    ...(state.soundPosition
      ? [{ id: "primary", x: state.soundPosition.x, y: state.soundPosition.y }]
      : []),
    ...state.throws.map((t) => ({
      id: t.throwId,
      x: t.position.x,
      y: t.position.y,
    })),
  ];

  const liveCount = state.nodes.filter((n) => n.connected !== false).length;

  /** Ends the room for everyone and returns to the start page. */
  const closeRoom = () => {
    liveRef.current?.stop();
    leave();
    navigate("/", { replace: true });
  };
  const btBridges = countBluetoothBridges(state.nodes, state.latencyByNode);
  const skewValues = Object.values(state.latencyByNode);
  const skewReadout =
    skewValues.length >= 2
      ? (() => {
          const vals = skewValues.map((l) => l.measuredOutputLatencyMs);
          const median = vals.slice().sort((a, b) => a - b)[Math.floor(vals.length / 2)]!;
          return Math.max(...vals.map((v) => Math.abs(v - median)));
        })()
      : skewValues.length === 1
        ? 0
        : null;

  const calibLabel = state.calib.active
    ? "Calibrating…"
    : skipCalib
      ? "Manual layout"
      : state.layout.some((l) => l.calibrated)
        ? "Calibrated"
        : "Not calibrated";
  const calibTone = state.calib.active
    ? "info"
    : skipCalib
      ? "warn"
      : state.layout.some((l) => l.calibrated)
        ? "ok"
        : "neutral";

  const roomGone =
    !session &&
    (noSavedSession ||
      (state.status === "error" &&
        (state.errorCode === "ROOM_NOT_FOUND" ||
          state.errorCode === "ROOM_EXPIRED" ||
          state.errorCode === "ROOM_CLOSED")));
  if (roomGone) {
    return (
      <RoomNotFound
        onCreateRoom={() => {
          setNoSavedSession(false);
          void createRoomAgain();
        }}
        onJoinRoom={() => navigate("/join")}
        error={local.error}
        busy={recovering}
      />
    );
  }

  if (state.status === "error" && state.errorCode === "UNREACHABLE") {
    return (
      <section className="grid min-h-dvh place-items-center bg-canvas p-6 text-center">
        <div>
          <p className="text-danger">{state.error}</p>
          {local.error && <p className="mt-2 text-sm text-danger">{local.error}</p>}
          <Button
            variant="primary"
            className="mt-4"
            disabled={recovering}
            onClick={() => void createRoomAgain()}
          >
            Retry
          </Button>
        </div>
      </section>
    );
  }

  const transport = transportState({
    fromOs: footer.fromOs,
    osPlaying: osNow?.playing ?? false,
    own: { playing, hasTrack: currentTrack !== null, canNext: avail.next },
  });
  const transportActions = transportHandlers({
    fromOs: footer.fromOs,
    sendOs: (c) => void nowPlayingControl(c).catch(() => undefined),
    own: {
      playPause: () => {
        if (playing) pauseTransport();
        else playCurrentAsset(positionMs);
      },
      prev: prevTrack,
      next: nextTrack,
    },
  });
  return (
    <>
      <WorkspaceShell
        banners={
          <>
            {desktopApp && liveState.prompt && (
              <div role="alert" className="bg-[#5a4a1f] px-4 py-2 text-center text-sm text-ink">
                <strong>{liveState.prompt.title}</strong> {liveState.prompt.body}{" "}
                {liveState.prompt.deepLink && (
                  <a className="underline" href={liveState.prompt.deepLink}>
                    {liveState.prompt.actionLabel}
                  </a>
                )}
                <Button size="sm" variant="ghost" className="ml-2" onClick={() => liveRef.current?.retryNative()}>
                  Try again
                </Button>
              </div>
            )}
            {state.notice && (
              <div className="bg-[#5a4a1f] px-4 py-2 text-center text-sm font-semibold text-ink">
                {state.notice}
              </div>
            )}
          </>
        }
        sidebar={
          <Sidebar
            code={code}
            joinUrl={joinUrl}
            deviceCount={liveCount}
            activeNav={activeNav}
            onNav={scrollToPanel}
            copied={copied}
            onCopy={() => void copyLink()}
            onShare={() => void shareRoom()}
            isHost={isHost}
          />
        }
        main={
          activeNav === "settings" && isHost ? (
            <SettingsView
              roomTitle={`Room ${code}`}
              metrics={sessionMetrics}
              onLocalizationError={setLocalizationError}
              onExportMetrics={exportMetrics}
              live={{
                support: liveRef.current?.support() ?? { supported: false, reason: "no-getdisplaymedia", message: "Checking browser support…" },
                state: liveState,
                onStartTab: () => void liveRef.current?.startTab(),
                onStartNative: () => void liveRef.current?.startNative(),
                onRetry: () => liveRef.current?.retryNative(),
                onStop: () => liveRef.current?.stop(),
                onDelay: (ms) => liveRef.current?.setDelay(ms),
              }}
            />
          ) : (
            <>
              <RoomSettingsDialog
                open={roomSettingsOpen}
                onClose={() => setRoomSettingsOpen(false)}
                onSelect={() => undefined}
                mode={connection.mode}
                platform={connection.platform}
                bluetoothAvailable={connection.bluetoothAvailable}
                live
                onCloseRoom={() => {
                  setRoomSettingsOpen(false);
                  setCloseRoomOpen(true);
                }}
              />
              <CloseRoomDialog
                open={closeRoomOpen}
                others={Math.max(0, liveCount - 1)}
                onCancel={() => setCloseRoomOpen(false)}
                onConfirm={() => {
                  setCloseRoomOpen(false);
                  closeRoom();
                }}
              />
              <div id="panel-room">
                <RoomHeader
                  joinLink={joinDisplay}
                  roomTitle={`Room ${code}`}
                  liveCount={liveCount}
                  syncMs={skewReadout}
                  calibLabel={calibLabel}
                  calibTone={calibTone}
                  btBridgeCount={btBridges}
                  mode={mode}
                  onMode={applyMode}
                  onCalibrate={startCalibration}
                  onSkipCalib={placeManualGrid}
                  onSettings={() => setRoomSettingsOpen(true)}
                  onCloseRoom={() => setCloseRoomOpen(true)}
                  isHost={isHost}
                />
              </div>

              <MapFrame
                caption="Room map · drag speakers to fine-tune"
                hint={<MapHint mode={mode} />}
                micOn={micBanner}
              >
                <RoomMap
                  devices={mapDevices}
                  sounds={sounds}
                  spotlightNodeIds={state.spotlightNodeIds}
                  height={340}
                  interactive={isHost}
                  showHint={false}
                  onDragDevice={(nodeId, x, y) => {
                    if (!isHost || !can("host", "layout.override")) return;
                    client.send({ type: "layout.override", nodeId, position: { x, y } });
                  }}
                  onSwipe={
                    state.throwAllowed
                      ? (origin, velocity) => {
                          const hostTimeMs = clock.current?.hostTimeNow() ?? Date.now();
                          markThrowGesture(hostTimeMs);
                          client.send({
                            type: "throw.intent",
                            soundId: selectedThrowSound,
                            origin,
                            velocity,
                            hostTimeMs,
                          });
                        }
                      : undefined
                  }
                />
              </MapFrame>
              <div>
                {isHost && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      onClick={() =>
                        client.send({
                          type: "layout.transform",
                          rotationRad: state.layoutTransform.rotationRad + Math.PI / 2,
                          flipX: state.layoutTransform.flipX,
                          flipY: state.layoutTransform.flipY,
                        })
                      }
                    >
                      Rotate
                    </Button>
                    <Button
                      size="sm"
                      onClick={() =>
                        client.send({
                          type: "layout.transform",
                          rotationRad: state.layoutTransform.rotationRad,
                          flipX: !state.layoutTransform.flipX,
                          flipY: state.layoutTransform.flipY,
                        })
                      }
                    >
                      Flip
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => client.send({ type: "layout.reset" })}
                    >
                      Reset to calibrated
                    </Button>
                  </div>
                )}
                {skipCalib && (
                  <p className="mt-2 text-sm text-muted">
                    Manual layout active — drag nodes on the map.
                  </p>
                )}
              </div>

              {isHost && (
                <>
                  {!desktopApp && (
                    <DemoPackStrip
                      disabled={!isHost || assetsUnavailable}
                      fileError={assetsUnavailable ? LOCAL_ASSETS_NOTE : fileError}
                      onPlayDemo={(id) => void playDemo(id)}
                      onOpenSoundboard={() => {
                        setShowSoundboard(true);
                        scrollToPanel("demo");
                      }}
                      onUploadClick={() => {
                        scrollToPanel("sources");
                        fileRef.current?.click();
                      }}
                    />
                  )}

                  {!desktopApp && (
                  <PanelCard id="panel-sources" title="Sources">
                    {!desktopApp && (
                      <>
                    <input
                      ref={fileRef}
                      type="file"
                      accept=".mp3,.wav,.flac,audio/*"
                      hidden
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void uploadLocalFile(f);
                      }}
                    />
                    <div
                      className="rounded-md border border-dashed border-border bg-elevated/50 p-4"
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        const f = e.dataTransfer.files?.[0];
                        if (f) void uploadLocalFile(f);
                      }}
                    >
                      <Button variant="secondary" onClick={() => fileRef.current?.click()}>
                        Local file (MP3 / WAV / FLAC)
                      </Button>
                      <p className="mt-2 text-sm text-muted">
                        Drop up to 50 MB — UI stays interactive during upload.
                      </p>
                    </div>
                    {fileError && <p className="mt-2 text-sm text-danger">{fileError}</p>}
                    {currentAssetId && (
                      <Button
                        className="mt-3"
                        variant="primary"
                        onClick={() => playCurrentAsset(0)}
                      >
                        Play uploaded / current asset
                      </Button>
                    )}

                      </>
                    )}
                    <div className={`mt-4 ${showSoundboard ? "ring-1 ring-accent/40 rounded-md p-3" : ""}`}>
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-faint">
                        Soundboard one-shots
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          active={selectedThrowSound === "program"}
                          title="Swipe toward a speaker to hand it the music for a few seconds"
                          onClick={() => setSelectedThrowSound("program")}
                        >
                          Hand off the music
                        </Button>
                        {!desktopApp && SOUNDBOARD_IDS.map((id) => (
                          <Button
                            key={id}
                            size="sm"
                            active={selectedThrowSound === id}
                            onClick={() => {
                              setSelectedThrowSound(id);
                              void buildSoundboardWav(id);
                            }}
                          >
                            {id}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </PanelCard>
                  )}

                  <BluetoothSpeakers speakers={btSpeakers} />
                </>
              )}
            </>
          )
        }
        inspector={
          <>
            {isHost && (
              <SurroundCard
                surround={state.surround}
                onChange={(patch) => {
                  client.send({
                    type: "surround.set",
                    enabled: patch.enabled,
                    presetId: patch.presetId,
                    intensity: patch.intensity,
                    speed: patch.speed,
                  });
                }}
              />
            )}
            <SpeakersCard
              nodes={state.nodes}
              latencyByNode={state.latencyByNode}
              isHost={isHost}
              onSetRole={(nodeId, role) => setRole(nodeId, role)}
              onSetDevice={(nodeId, patch) => setDevice(nodeId, patch)}
              onNormalize={() => normalizeVolumes()}
              onCalibrateDevice={(id) => calibrateDevice(id)}
              canCalibrateDevice={(id) =>
                state.layout.filter(
                  (n) =>
                    n.calibrated &&
                    n.nodeId !== id &&
                    state.nodes.some((p) => p.nodeId === n.nodeId && p.connected && !p.virtual),
                ).length >= 2
              }
            />
          </>
        }
        transport={
          <TransportBar
            title={footer.title}
            subtitle={footer.subtitle}
            artwork={artwork}
            artworkUrl={footer.artworkUrl}
            paused={footer.paused}
            sourceLabel={footer.fromOs ? (osNow?.sourceApp ?? undefined) : undefined}
            hideFavorite={footer.fromOs}
            playing={transport.playing}
            osControlled={transport.osControlled}
            positionMs={positionMs}
            durationMs={durationMs}
            throwAllowed={state.throwAllowed}
            skewMs={skewReadout}
            volume={volume}
            muted={muted}
            isHost={isHost}
            hasTrack={transport.hasTrack}
            shuffle={shuffle}
            repeat={repeat}
            canShuffle={avail.shuffle}
            canNext={transport.canNext}
            favorite={currentTrackId !== null && favorites.isFavorite(currentTrackId)}
            onShuffle={() => setShuffle((v) => !v)}
            onRepeat={() => setRepeat(nextRepeat)}
            onPrev={transportActions.onPrev}
            onNext={transportActions.onNext}
            onToggleFavorite={() => {
              if (currentTrackId !== null) favorites.toggle(currentTrackId);
            }}
            onToggleMute={toggleMute}
            onPlayPause={transportActions.onPlayPause}
            onSeek={seekTransport}
            onToggleThrow={setThrowAllowed}
            onVolume={(v) => {
              setVolume(v);
              if (v > 0) setMuted(false);
              AudioEngine.get().setUserVolume(v);
            }}
          />
        }
      />
    </>
  );
}
