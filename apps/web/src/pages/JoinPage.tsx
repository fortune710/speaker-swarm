import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  isValidRoomCode,
  normalizeRoomCode,
} from "@swarm/core";
import { AudioEngine } from "../audio/AudioEngine";
import {
  installWakeLockVisibilityHandler,
  isWakeLockUnsupported,
  requestWakeLock,
} from "../audio/wakeLock";
import { RoomMap } from "../components/RoomMap";
import { useRoomContext } from "../hooks/RoomProvider";
import { mark } from "../lib/telemetry";
import { getSignalingClient } from "../signaling/SignalingClient";

type JoinUiState = "idle" | "connecting" | "joined" | "error";

export function JoinPage() {
  const [params] = useSearchParams();
  const { state, joinRoom, markThrowGesture, client: roomClient, clock } =
    useRoomContext();
  const initial = normalizeRoomCode(params.get("c") ?? "");
  const token = params.get("t") ?? undefined;
  const [code, setCode] = useState(initial);
  const [ui, setUi] = useState<JoinUiState>("idle");
  const [localError, setLocalError] = useState<string | null>(null);
  const [wakeOk, setWakeOk] = useState<boolean | null>(null);

  useEffect(() => {
    void getSignalingClient().connect();
    return installWakeLockVisibilityHandler();
  }, []);

  useEffect(() => {
    if (state.status === "joined" && state.session?.role !== "host") {
      setUi("joined");
      mark("joined_ack");
    } else if (state.status === "error") {
      setUi("error");
      setLocalError(mapError(state.errorCode, state.error));
    } else if (state.status === "connecting") {
      setUi("connecting");
    }
  }, [state]);

  const codeValid = useMemo(() => isValidRoomCode(code), [code]);

  async function onJoinTap() {
    mark("tap");
    setLocalError(null);

    const normalized = normalizeRoomCode(code);
    setCode(normalized);
    if (!isValidRoomCode(normalized)) {
      setUi("error");
      setLocalError("Enter a valid 4-character room code.");
      return;
    }

    setUi("connecting");

    // Synchronously create/resume AudioEngine inside the gesture
    const engine = AudioEngine.get();
    await engine.unlock();

    await joinRoom({ code: normalized, joinToken: token });

    const ok = await requestWakeLock();
    setWakeOk(ok);
  }

  return (
    <section className="join-page">
      <div className="join-card panel">
        <h1 className="brand" style={{ fontSize: "2rem" }}>
          Swarm <span>Speaker</span>
        </h1>
        <p className="hint">Enter the room code or open a QR link.</p>
        <input
          value={code}
          onChange={(e) => setCode(normalizeRoomCode(e.target.value).slice(0, 4))}
          placeholder="ABCD"
          maxLength={4}
          aria-label="Room code"
          autoCapitalize="characters"
          autoCorrect="off"
        />
        <button
          className="btn"
          disabled={
            ui === "connecting" ||
            ui === "joined" ||
            (code.length === 4 && !codeValid)
          }
          onClick={() => void onJoinTap()}
        >
          {ui === "connecting"
            ? "Joining…"
            : ui === "joined"
              ? "Joined — sound enabled"
              : "Join & Enable Sound"}
        </button>
        {(localError || (ui === "error" && state.error)) && (
          <p className="error">{localError ?? state.error}</p>
        )}
        {ui === "joined" && (
          <>
            <p className="hint" style={{ marginTop: "1rem" }}>
              {wakeOk === false || isWakeLockUnsupported()
                ? "Keep this screen on for the best experience."
                : "Screen wake lock active."}
            </p>
            {!state.throwAllowed && (
              <p className="hint">Throwing is disabled by the host.</p>
            )}
            <div style={{ marginTop: "1rem", textAlign: "left" }}>
              <RoomMap
                devices={state.nodes.map((n) => {
                  const layout = state.layout.find((l) => l.nodeId === n.nodeId);
                  return {
                    nodeId: n.nodeId,
                    label: n.displayName ?? n.nodeId.slice(0, 8),
                    role: n.role,
                    x: layout?.position.x ?? 0,
                    y: layout?.position.y ?? 0,
                    uncertaintyM: layout?.uncertaintyM,
                    calibrated: layout?.calibrated ?? n.calibrated,
                    health: n.health,
                  };
                })}
                sounds={[
                  ...(state.soundPosition
                    ? [
                        {
                          id: "primary",
                          x: state.soundPosition.x,
                          y: state.soundPosition.y,
                        },
                      ]
                    : []),
                  ...state.throws.map((t) => ({
                    id: t.throwId,
                    x: t.position.x,
                    y: t.position.y,
                  })),
                ]}
                onSwipe={
                  state.throwAllowed
                    ? (origin, velocity) => {
                        const hostTimeMs =
                          clock.current?.hostTimeNow() ?? Date.now();
                        markThrowGesture(hostTimeMs);
                        roomClient.send({
                          type: "throw.intent",
                          soundId: "click",
                          origin,
                          velocity,
                          hostTimeMs,
                        });
                      }
                    : undefined
                }
              />
            </div>
          </>
        )}
        <p style={{ marginTop: "1.5rem" }}>
          <Link to="/">Back</Link>
        </p>
      </div>
    </section>
  );
}

function mapError(code?: string, message?: string): string {
  switch (code) {
    case "ROOM_NOT_FOUND":
      return "No room found for that code. Check the code and try again.";
    case "ROOM_EXPIRED":
      return "That room has expired. Ask the host to create a new one.";
    case "ROOM_FULL":
      return "This room is full (30 devices). Try again later.";
    case "FORBIDDEN":
      return "Unable to join with that link. Try entering the code manually.";
    case "UNREACHABLE":
      return "Can't reach the signaling server. Check Wi‑Fi and retry.";
    default:
      return message ?? "Something went wrong joining the room.";
  }
}
