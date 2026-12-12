import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { can, assertNoRawAudio, type SessionMetrics } from "@swarm/core";
import { QrCode } from "../components/QrCode";
import { RoomMap } from "../components/RoomMap";
import { MetricsOverlay } from "../components/MetricsOverlay";
import { useRoomContext } from "../hooks/RoomProvider";
import { buildCalibrationSchedule } from "../audio/calibration";
import {
  SOUNDBOARD_IDS,
  buildDemoWav,
  buildSoundboardWav,
  type DemoId,
} from "../audio/demoAssets";
import { PROTOCOL_VERSION } from "@swarm/core";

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
  const fileRef = useRef<HTMLInputElement>(null);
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

    // Decode in browser; FLAC may fail on some Safari — fall back with message
    try {
      const ab = await file.arrayBuffer();
      const ctx = new AudioContext();
      try {
        await ctx.decodeAudioData(ab.slice(0));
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
      // Server broadcasts asset.load after streamed upload.
      const json = (await res.json()) as { assetId: string };
      setCurrentAssetId(json.assetId);
    } catch (e) {
      setFileError(e instanceof Error ? e.message : "Upload failed");
    }
  }

  function playCurrentAsset() {
    if (!isHost || !currentAssetId) return;
    const hostTimeMs = (clock.current?.hostTimeNow() ?? Date.now()) + 500;
    client.send({
      type: "transport.play",
      assetId: currentAssetId,
      hostTimeMs,
      positionMs: 0,
    });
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
    // Server already broadcast asset.load from the upload handler.
    client.send({ type: "demo.play", demoId });
    const hostTimeMs = (clock.current?.hostTimeNow() ?? Date.now()) + 500;
    setTimeout(() => {
      client.send({
        type: "transport.play",
        assetId: json.assetId,
        hostTimeMs,
        positionMs: 0,
      });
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

  useEffect(() => {
    setMicBanner(state.calib.micOn);
  }, [state.calib.micOn]);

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

  if (state.status === "error" && state.errorCode === "UNREACHABLE") {
    return (
      <section className="hero">
        <p className="error">{state.error}</p>
        <button className="btn" onClick={() => void createRoom()}>
          Retry
        </button>
      </section>
    );
  }

  return (
    <>
      {micBanner && (
        <div className="banner">Microphone is on for calibration</div>
      )}
      {state.notice && (
        <div className="banner" style={{ background: "#5a4a1f" }}>
          {state.notice}
        </div>
      )}
      <header style={{ padding: "1rem 1.5rem" }}>
        <Link to="/" className="brand" style={{ fontSize: "1.4rem" }}>
          Swarm <span>Speaker</span>
        </Link>
      </header>
      <div className="lobby">
        <section className="panel">
          <h2 style={{ marginTop: 0 }}>Room code</h2>
          <p className="code-xl" aria-label="room code">
            {code}
          </p>
          <QrCode value={joinUrl} />
          <div className="cta" style={{ marginTop: "1rem" }}>
            <button className="btn secondary" onClick={() => void copyLink()}>
              {copied ? "Copied" : "Copy join link"}
            </button>
            {typeof navigator.share === "function" && (
              <button
                className="btn secondary"
                onClick={() =>
                  void navigator.share({ title: "Join Swarm Speaker", url: joinUrl })
                }
              >
                Share
              </button>
            )}
          </div>
          <h3>Room map</h3>
          <RoomMap
            devices={mapDevices}
            sounds={sounds}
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
            <div className="cta" style={{ marginTop: "0.75rem" }}>
              <button
                className="btn secondary"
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
              </button>
              <button
                className="btn secondary"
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
              </button>
              <button
                className="btn secondary"
                onClick={() => client.send({ type: "layout.reset" })}
              >
                Reset to calibrated
              </button>
            </div>
          )}
        </section>
        <section className="panel">
          <h2 style={{ marginTop: 0 }}>Nodes</h2>
          <ul className="node-list">
            {state.nodes.map((n) => {
              const lat = state.latencyByNode[n.nodeId];
              return (
                <li key={n.nodeId}>
                  <div>
                    <div>{n.displayName ?? n.nodeId.slice(0, 8)}</div>
                    <div className="role-tag">
                      {n.role}
                      {n.health && n.health !== "ok" ? ` · ${n.health}` : ""}
                      {lat
                        ? ` · ${Math.round(lat.measuredOutputLatencyMs)}ms`
                        : ""}
                      {lat?.skewWarning ? " · skew!" : ""}
                    </div>
                    {isHost && (
                      <label className="hint" style={{ display: "block", marginTop: 4 }}>
                        Trim ±50 ms
                        <input
                          type="range"
                          min={-50}
                          max={50}
                          step={1}
                          value={lat?.delayTrimMs ?? 0}
                          onChange={(e) =>
                            client.send({
                              type: "delay.trim",
                              nodeId: n.nodeId,
                              delayTrimMs: Number(e.target.value),
                            })
                          }
                        />
                      </label>
                    )}
                  </div>
                  {isHost && n.role !== "host" && (
                    <div className="cta">
                      {n.role !== "controller" ? (
                        <button
                          className="btn secondary"
                          onClick={() => setRole(n.nodeId, "controller")}
                        >
                          Make Co-Controller
                        </button>
                      ) : (
                        <button
                          className="btn secondary"
                          onClick={() => setRole(n.nodeId, "node")}
                        >
                          Demote
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {isHost && (
            <div style={{ marginTop: "1.25rem", display: "grid", gap: "0.75rem" }}>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={state.throwAllowed}
                  onChange={(e) => setThrowAllowed(e.target.checked)}
                />
                Allow throwing
              </label>
              <button className="btn" onClick={startCalibration}>
                Calibrate
              </button>
              <button className="btn secondary" onClick={placeManualGrid}>
                Skip calibration (manual layout)
              </button>
              {skipCalib && (
                <p className="hint">Manual layout active — drag nodes on the map.</p>
              )}

              <h3>Audio source</h3>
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
                className="dropzone"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) void uploadLocalFile(f);
                }}
              >
                <button className="btn secondary" onClick={() => fileRef.current?.click()}>
                  Local file (MP3 / WAV / FLAC)
                </button>
                <p className="hint">Drop up to 50 MB — UI stays interactive during upload.</p>
              </div>
              {fileError && <p className="error">{fileError}</p>}
              {currentAssetId && (
                <button className="btn" onClick={playCurrentAsset}>
                  Play uploaded / current asset
                </button>
              )}
              <label className="hint">
                Localization error vs tape (m)
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="0.40"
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

              <h3>Surround</h3>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={state.surround.enabled}
                  onChange={(e) =>
                    client.send({ type: "surround.set", enabled: e.target.checked })
                  }
                />
                Dynamic Surround Fluctuation
              </label>
              <label>
                Preset
                <select
                  value={state.surround.presetId}
                  onChange={(e) =>
                    client.send({
                      type: "surround.set",
                      presetId: e.target.value as typeof state.surround.presetId,
                    })
                  }
                >
                  <option value="gentle_drift">Gentle Drift</option>
                  <option value="room_orbit">Room Orbit</option>
                </select>
              </label>
              <label>
                Intensity
                <select
                  value={state.surround.intensity}
                  onChange={(e) =>
                    client.send({
                      type: "surround.set",
                      intensity: e.target.value as typeof state.surround.intensity,
                    })
                  }
                >
                  <option value="subtle">Subtle</option>
                  <option value="balanced">Balanced</option>
                  <option value="dramatic">Dramatic</option>
                </select>
              </label>
              <label>
                Speed
                <select
                  value={state.surround.speed}
                  onChange={(e) =>
                    client.send({
                      type: "surround.set",
                      speed: e.target.value as typeof state.surround.speed,
                    })
                  }
                >
                  <option value="slow">Slow</option>
                  <option value="medium">Medium</option>
                  <option value="dynamic">Dynamic</option>
                </select>
              </label>

              <h3>Demos</h3>
              <div className="cta">
                <button className="btn" onClick={() => void playDemo("flying_bee")}>
                  Flying Bee
                </button>
                <button className="btn" onClick={() => void playDemo("rolling_thunder")}>
                  Rolling Thunder
                </button>
                <button className="btn" onClick={() => void playDemo("ping_pong")}>
                  Ping-Pong
                </button>
              </div>
              <h3>Soundboard</h3>
              <div className="cta">
                {SOUNDBOARD_IDS.map((id) => (
                  <button
                    key={id}
                    className={`btn secondary${selectedThrowSound === id ? " active" : ""}`}
                    onClick={() => {
                      setSelectedThrowSound(id);
                      void buildSoundboardWav(id);
                    }}
                  >
                    {id}
                  </button>
                ))}
              </div>

              <button className="btn secondary" onClick={() => setMetricsOpen(true)}>
                Metrics
              </button>
            </div>
          )}
        </section>
      </div>
      <MetricsOverlay
        open={metricsOpen}
        metrics={sessionMetrics}
        onClose={() => setMetricsOpen(false)}
        onExport={exportMetrics}
      />
    </>
  );
}
