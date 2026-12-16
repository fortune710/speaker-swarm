import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  isValidRoomCode,
  normalizeRoomCode,
} from "@swarm/core";
import { AudioEngine } from "../audio/AudioEngine";
import {
  installContextResumer,
  setupMediaSession,
  startKeepAlive,
} from "../audio/backgroundPlayback";
import {
  installWakeLockVisibilityHandler,
  isWakeLockUnsupported,
  requestWakeLock,
} from "../audio/wakeLock";
import { BrandLogo } from "../brand/BrandLogo";
import { RoomMap } from "../components/RoomMap";
import { Button } from "../components/ui/Button";
import { PanelCard } from "../components/ui/PanelCard";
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
  const [audioBlocked, setAudioBlocked] = useState(false);
  const keepAlive = useRef<{ stop: () => void } | null>(null);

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

  // While joined: show the room as a player, and bring the audio back after a lock or a call.
  useEffect(() => {
    if (ui !== "joined") return;
    const engine = AudioEngine.get();
    const offSession = setupMediaSession(
      typeof navigator !== "undefined" ? navigator.mediaSession : undefined,
      (init) => new MediaMetadata(init),
      { title: "Swarm", artist: `Room ${normalizeRoomCode(code)}` },
      { onPlay: () => void engine.ctx.resume(), onPause: () => undefined },
    );
    const offResume = installContextResumer(engine.ctx, document, setAudioBlocked);
    return () => {
      offSession();
      offResume();
      keepAlive.current?.stop();
      keepAlive.current = null;
    };
  }, [ui, code]);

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

    const engine = AudioEngine.get();
    await engine.unlock();
    // Still inside the tap: a silent loop keeps the tab alive as media when the screen locks.
    keepAlive.current = startKeepAlive(() => new Audio());

    await joinRoom({ code: normalized, joinToken: token });

    const ok = await requestWakeLock();
    setWakeOk(ok);
  }

  return (
    <section className="relative grid min-h-dvh place-items-center overflow-hidden bg-canvas px-4 py-8">
      <div
        className="pointer-events-none absolute inset-0"
        aria-hidden
        style={{
          background:
            "radial-gradient(800px 420px at 50% -20%, rgba(30,215,96,0.14), transparent 55%)",
        }}
      />
      <PanelCard className="relative z-10 w-full max-w-md text-center shadow-dialog">
        <div className="mb-2 flex justify-center">
          <BrandLogo size="md" />
        </div>
        <p className="m-0 text-sm text-muted">Enter the room code or open a QR link.</p>
        <input
          value={code}
          onChange={(e) => setCode(normalizeRoomCode(e.target.value).slice(0, 4))}
          placeholder="ABCD"
          maxLength={4}
          aria-label="Room code"
          autoCapitalize="characters"
          autoCorrect="off"
          className="mt-4 w-full rounded-pill bg-elevated px-4 py-3 text-center font-mono text-2xl font-bold tracking-[0.35em] text-ink uppercase inset-ring"
        />
        <Button
          className="mt-4 w-full"
          variant="primary"
          size="lg"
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
        </Button>
        {(localError || (ui === "error" && state.error)) && (
          <p className="mt-3 text-sm text-danger">{localError ?? state.error}</p>
        )}
        {ui === "joined" && (
          <>
            <p className="mt-4 text-sm text-muted">
              {wakeOk === false || isWakeLockUnsupported()
                ? "Keep this screen on for the best experience."
                : "Screen wake lock active."}
            </p>
            {audioBlocked && (
              <Button
                className="mt-3"
                variant="primary"
                onClick={() => void AudioEngine.get().unlock()}
              >
                Playback paused. Tap to resume.
              </Button>
            )}
            <p className="text-sm text-muted">
              On iPhone, locking the screen may still pause playback.
            </p>
            {!state.throwAllowed && (
              <p className="text-sm text-muted">Throwing is disabled by the host.</p>
            )}
            <div className="mt-4 text-left">
              <RoomMap
                spotlightNodeIds={state.spotlightNodeIds}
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
                  ...state.throws.map((t) => (
                    {
                      id: t.throwId,
                      x: t.position.x,
                      y: t.position.y,
                    }
                  )),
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
        <p className="mt-6">
          <Link to="/" className="text-sm font-semibold text-muted no-underline hover:text-ink">
            Back
          </Link>
        </p>
      </PanelCard>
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
