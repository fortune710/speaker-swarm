import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { can, assertNoRawAudio, type SessionMetrics } from "@swarm/core";
import { RoomMap } from "../components/RoomMap";
import { MetricsOverlay } from "../components/MetricsOverlay";
import { PillButton } from "../components/ui/PillButton";
import { PanelCard } from "../components/ui/PanelCard";
import { useRoomContext } from "../hooks/RoomProvider";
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
import { TransportBar } from "../layout/TransportBar";

const DEMO_ART: Record<string, string> = {
  flying_bee: "from-[#f6d365] via-[#fda085] to-[#fbc2eb]",
  rolling_thunder: "from-[#667eea] via-[#764ba2] to-[#1e3a5f]",
  ping_pong: "from-[#11998e] via-[#38ef7d] to-[#1ed760]",
  local: "from-[#1ed760] via-[#11998e] to-[#1f1f1f]",
};

export function HostLobby() {
  const { code: routeCode } = useParams();
  const {
    state,
    setRole,
    setThrowAllowed,
    client,
    clock,
    createRoom,
    markThrowGesture,
    setLocalizationError,
  } = useRoomContext();
  const [copied, setCopied] = useState(false);
  const [micBanner, setMicBanner] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [selectedThrowSound, setSelectedThrowSound] = useState("click");
  const [skipCalib, setSkipCalib] = useState(false);
  const [currentAssetId, setCurrentAssetId] = useState<string | null>(null);
  const [trackTitle, setTrackTitle] = useState("No track loaded");
  const [trackSubtitle, setTrackSubtitle] = useState("Pick a demo or upload audio");
  const [artworkClass, setArtworkClass] = useState(DEMO_ART.local);
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [volume, setVolume] = useState(1);
  const [mode, setMode] = useState<StageMode>("static");
  const [activeNav, setActiveNav] = useState<WorkspaceNavId>("room");
  const [showSoundboard, setShowSoundboard] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const playStartedAt = useRef<number | null>(null);
  const sessionMetrics = state.metrics;

  const session = state.session;
  const code = session?.code ?? routeCode ?? "";
  const joinToken = session?.joinToken ?? "";

  const joinUrl = useMemo(() => {
    const origin = window.location.origin;
    const q = new URLSearchParams({ c: code });
    if (joinToken) q.set("t", joinToken);
    return `${origin}/join?${q.toString()}`;
  }, [code, joinToken]);

  useEffect(() => {
    if (session || !code) return;
    let cancelled = false;
    const resume = sessionStorage.getItem("swarm.resume");
    if (!resume) return;
    try {
      const parsed = JSON.parse(resume) as {
        code: string;
        resumeToken: string;
        joinToken?: string;
      };
      if (parsed.code !== code) return;
      void client.connect().then(() => {
        if (cancelled) return;
        client.send({
          type: "room.join",
          code: parsed.code,
          resumeToken: parsed.resumeToken,
          joinToken: parsed.joinToken,
        });
      });
    } catch {
      // ignore
    }
    return () => {
      cancelled = true;
    };
  }, [session, code, client]);

  const isHost = session?.role === "host";

  useEffect(() => {
    if (!playing || durationMs <= 0) return;
    const id = window.setInterval(() => {
      if (playStartedAt.current == null) return;
      const elapsed = performance.now() - playStartedAt.current;
      setPositionMs(Math.min(durationMs, elapsed));
      if (elapsed >= durationMs) {
        setPlaying(false);
        playStartedAt.current = null;
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [playing, durationMs]);

  async function copyLink() {
    await navigator.clipboard.writeText(joinUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  function startCalibration() {
    if (!isHost || !can("host", "calib.start")) return;
    const nodeIds = state.nodes.map((n) => n.nodeId);
    const hostNow = clock.current?.hostTimeNow() ?? Date.now();
    const sessionId = crypto.randomUUID();
    const { schedule, chirpSpec } = buildCalibrationSchedule(nodeIds, hostNow, {
      reps: 1,
    });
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
      setArtworkClass(DEMO_ART.local!);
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

  function playCurrentAsset(fromMs = 0) {
    if (!isHost || !currentAssetId) return;
    const startMs = Math.max(0, fromMs);
    const hostTimeMs = (clock.current?.hostTimeNow() ?? Date.now()) + 500;
    client.send({
      type: "transport.play",
      assetId: currentAssetId,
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

  async function playDemo(demoId: DemoId) {
    if (!isHost || !can("host", "demo.play")) return;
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
    setArtworkClass(DEMO_ART[demoId] ?? DEMO_ART.local!);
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
    setActiveNav(id);
    const map: Record<WorkspaceNavId, string> = {
      room: "panel-room",
      demo: "panel-demo",
      sources: "panel-sources",
      devices: "panel-devices",
      settings: "panel-settings",
    };
    document.getElementById(map[id])?.scrollIntoView({ behavior: "smooth", block: "start" });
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

  if (state.status === "error" && state.errorCode === "UNREACHABLE") {
    return (
      <section className="grid min-h-dvh place-items-center bg-canvas p-6 text-center">
        <div>
          <p className="text-danger">{state.error}</p>
          <PillButton variant="primary" className="mt-4" onClick={() => void createRoom()}>
            Retry
          </PillButton>
        </div>
      </section>
    );
  }

  return (
    <>
      <WorkspaceShell
        banners={
          <>
            {micBanner && (
              <div className="bg-[#7a1f1f] px-4 py-2 text-center text-sm font-semibold text-ink">
                Microphone is on for calibration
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
            canShare={typeof navigator.share === "function"}
            onShare={() =>
              void navigator.share({ title: "Join Swarm Speaker", url: joinUrl })
            }
            isHost={isHost}
          />
        }
        main={
          <>
            <div id="panel-room">
              <RoomHeader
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
                isHost={isHost}
              />
            </div>

            <PanelCard>
              <RoomMap
                devices={mapDevices}
                sounds={sounds}
                height={340}
                interactive={isHost}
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
              {isHost && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <PillButton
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
                  </PillButton>
                  <PillButton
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
                  </PillButton>
                  <PillButton
                    size="sm"
                    variant="outline"
                    onClick={() => client.send({ type: "layout.reset" })}
                  >
                    Reset to calibrated
                  </PillButton>
                </div>
              )}
              {skipCalib && (
                <p className="mt-2 text-sm text-muted">
                  Manual layout active — drag nodes on the map.
                </p>
              )}
            </PanelCard>

            {isHost && (
              <>
                <DemoPackStrip
                  disabled={!isHost}
                  fileError={fileError}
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

                <PanelCard id="panel-sources" title="Sources">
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
                    <PillButton variant="secondary" onClick={() => fileRef.current?.click()}>
                      Local file (MP3 / WAV / FLAC)
                    </PillButton>
                    <p className="mt-2 text-sm text-muted">
                      Drop up to 50 MB — UI stays interactive during upload.
                    </p>
                  </div>
                  {fileError && <p className="mt-2 text-sm text-danger">{fileError}</p>}
                  {currentAssetId && (
                    <PillButton
                      className="mt-3"
                      variant="primary"
                      onClick={() => playCurrentAsset(0)}
                    >
                      Play uploaded / current asset
                    </PillButton>
                  )}

                  <div className={`mt-4 ${showSoundboard ? "ring-1 ring-accent/40 rounded-md p-3" : ""}`}>
                    <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-faint">
                      Soundboard one-shots
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {SOUNDBOARD_IDS.map((id) => (
                        <PillButton
                          key={id}
                          size="sm"
                          active={selectedThrowSound === id}
                          onClick={() => {
                            setSelectedThrowSound(id);
                            void buildSoundboardWav(id);
                          }}
                        >
                          {id}
                        </PillButton>
                      ))}
                    </div>
                  </div>
                </PanelCard>
              </>
            )}
          </>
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
              onTrim={(nodeId, delayTrimMs) =>
                client.send({ type: "delay.trim", nodeId, delayTrimMs })
              }
              onSetRole={(nodeId, role) => setRole(nodeId, role)}
              onAdd={() => void copyLink()}
            />
            {isHost && (
              <PanelCard id="panel-settings-extra" title="Settings">
                <label className="block text-sm text-muted">
                  Localization error vs tape (m)
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0.40"
                    className="mt-1 w-full rounded-md bg-elevated px-3 py-2 text-ink inset-ring"
                    onBlur={(e) => {
                      const raw = e.target.value.trim();
                      // Blank means "not measured"; an explicit 0 is still valid.
                      if (raw === "") {
                        setLocalizationError(undefined);
                        return;
                      }
                      const v = Number(raw);
                      if (Number.isFinite(v) && v >= 0) setLocalizationError(v);
                    }}
                  />
                </label>
                <PillButton
                  className="mt-3"
                  variant="outline"
                  onClick={() => setMetricsOpen(true)}
                >
                  Metrics overlay
                </PillButton>
              </PanelCard>
            )}
          </>
        }
        transport={
          <TransportBar
            title={trackTitle}
            subtitle={trackSubtitle}
            artworkClass={artworkClass}
            playing={playing}
            positionMs={positionMs}
            durationMs={durationMs}
            throwAllowed={state.throwAllowed}
            skewMs={skewReadout}
            volume={volume}
            isHost={isHost}
            onPlayPause={() => {
              if (playing) pauseTransport();
              else playCurrentAsset(positionMs);
            }}
            onSeek={seekTransport}
            onToggleThrow={setThrowAllowed}
            onVolume={(v) => {
              setVolume(v);
              AudioEngine.get().setUserVolume(v);
            }}
          />
        }
      />
      <MetricsOverlay
        open={metricsOpen}
        metrics={sessionMetrics}
        onClose={() => setMetricsOpen(false)}
        onExport={exportMetrics}
      />
    </>
  );
}
