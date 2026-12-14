import { useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BrandLogo } from "../brand/BrandLogo";
import { Button } from "../components/ui/Button";
import { useRoomContext } from "../hooks/RoomProvider";
import { useLocalMode } from "../hooks/useLocalMode";
import { LocalModeToggle } from "../layout/LocalModeToggle";
import { getSignalingClient } from "../signaling/SignalingClient";

export function StartPage() {
  const { state, createRoom } = useRoomContext();
  const navigate = useNavigate();
  const local = useLocalMode();

  useEffect(() => {
    void getSignalingClient().connect();
  }, []);

  useEffect(() => {
    if (state.status === "joined" && state.session?.role === "host") {
      navigate(`/host/${state.session.code}`, { replace: true });
    }
  }, [state.status, state.session, navigate]);

  return (
    <section className="relative grid min-h-dvh place-items-center overflow-hidden bg-canvas px-6 py-10 text-center">
      <div
        className="pointer-events-none absolute inset-0 opacity-80"
        aria-hidden
        style={{
          background:
            "radial-gradient(900px 480px at 15% -10%, rgba(30,215,96,0.16), transparent 55%), radial-gradient(700px 420px at 95% 10%, rgba(83,157,245,0.1), transparent 50%)",
        }}
      />
      <div className="relative z-10 max-w-lg">
        <div className="mb-6 flex justify-center">
          <BrandLogo size="hero" />
        </div>
        <p className="mx-auto m-0 max-w-md text-base text-muted leading-relaxed">
          Turn every phone in the room into a synchronized speaker. Create a
          room, share the code, and hit play.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button
            variant="primary"
            size="lg"
            disabled={state.status === "connecting"}
            onClick={() =>
              void (async () => {
                if (await local.ensureRelay()) await createRoom();
              })()
            }
          >
            {state.status === "connecting" ? "Creating…" : "Create room"}
          </Button>
          <Link
            to="/join"
            className="inline-flex items-center justify-center rounded-pill border border-border-light bg-transparent px-5 py-2.5 text-sm font-bold text-ink no-underline transition hover:border-ink"
          >
            Join room
          </Link>
        </div>
        <LocalModeToggle enabled={local.enabled} onChange={(on) => void local.setEnabled(on)} disabled={local.busy} />
        {local.error && <p className="mt-3 text-sm text-danger">{local.error}</p>}
        {state.error && (
          <p className="mt-6 text-sm text-danger">
            {state.error}{" "}
            {state.errorCode === "UNREACHABLE" && (
              <Button
                className="ml-2"
                size="sm"
                variant="secondary"
                onClick={() => void createRoom()}
              >
                Retry
              </Button>
            )}
          </p>
        )}
      </div>
    </section>
  );
}
