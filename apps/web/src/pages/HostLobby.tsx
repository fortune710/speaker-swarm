import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { can } from "@swarm/core";
import { QrCode } from "../components/QrCode";
import { useRoomContext } from "../hooks/RoomProvider";
import { buildCalibrationSchedule } from "../audio/calibration";
import { PROTOCOL_VERSION } from "@swarm/core";

export function HostLobby() {
  const { code: routeCode } = useParams();
  const { state, setRole, setThrowAllowed, client, clock, createRoom } =
    useRoomContext();
  const [copied, setCopied] = useState(false);
  const [micBanner, setMicBanner] = useState(false);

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
    // If refreshed as host, resume via sessionStorage (StrictMode-safe cancel)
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

  useEffect(() => {
    setMicBanner(state.calib.micOn);
  }, [state.calib.micOn]);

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
        </section>
        <section className="panel">
          <h2 style={{ marginTop: 0 }}>Nodes</h2>
          <ul className="node-list">
            {state.nodes.map((n) => (
              <li key={n.nodeId}>
                <div>
                  <div>{n.displayName ?? n.nodeId.slice(0, 8)}</div>
                  <div className="role-tag">{n.role}</div>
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
            ))}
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
            </div>
          )}
        </section>
      </div>
    </>
  );
}
