import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BrandLogo } from "../brand/BrandLogo";
import { Button } from "../components/ui/Button";
import { useRoomContext } from "../hooks/RoomProvider";
import { useConnectionMode } from "../hooks/useConnectionMode";
import { localModeReady } from "../hooks/useLocalMode";
import { useDesktopNearby } from "../hooks/useDesktopNearby";
import { NearbyRoomsList } from "../layout/NearbyRoomsList";
import { joinPlan } from "../lib/nearbyRooms";
import { RoomSettingsDialog } from "../layout/RoomSettings";
import { getSignalingClient } from "../signaling/SignalingClient";

const MODE_LABEL = { cloud: "Cloud", lan: "Local network", bluetooth: "Bluetooth" } as const;

export function StartPage() {
  const { state, createRoom } = useRoomContext();
  const navigate = useNavigate();
  const local = useConnectionMode();
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Rooms near this computer: only the desktop app can scan Wi-Fi and Bluetooth.
  const nearby = useDesktopNearby(local.platform === "desktop", true);
  // Joining over LAN needs a certificate-pinning bridge and Bluetooth needs a client role; neither is built.
  const planFor = (r: (typeof nearby)[number]) => joinPlan(r, { internet: true, lanJoin: false, bluetoothJoin: false });
  // Held from the click until createRoom() takes over, so a second click
  // cannot send a second room.create while the relay is still starting.
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);

  async function onCreate() {
    if (startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    try {
      if (await local.ensureRelay()) await createRoom();
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }

  useEffect(() => {
    // Warm the socket; a failure surfaces when Create is pressed.
    void localModeReady()
      .then(() => getSignalingClient().connect())
      .catch(() => undefined);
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
            disabled={state.status === "connecting" || starting || local.busy}
            onClick={() => void onCreate()}
          >
            {state.status === "connecting" || starting ? "Creating…" : "Create room"}
          </Button>
          <Link
            to="/join"
            className="inline-flex items-center justify-center rounded-pill border border-border-light bg-transparent px-5 py-2.5 text-sm font-bold text-ink no-underline transition hover:border-ink"
          >
            Join room
          </Link>
        </div>
        <div className="mt-6 flex justify-center">
          <Button variant="ghost" size="sm" onClick={() => setSettingsOpen(true)}>
            Room settings · {MODE_LABEL[local.mode]}
          </Button>
        </div>
        <RoomSettingsDialog
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onSelect={(m) => void local.setMode(m)}
          mode={local.mode}
          platform={local.platform}
          bluetoothAvailable={local.bluetoothAvailable}
          busy={local.busy || starting || state.status === "connecting"}
        />
        {local.platform === "desktop" && (
          <NearbyRoomsList
            rooms={nearby}
            canJoin={(r) => planFor(r) !== null}
            onJoin={(r) => navigate(`/join?c=${r.code}`)}
            busy={state.status === "connecting" || starting}
          />
        )}
        {local.error && <p className="mt-3 text-sm text-danger">{local.error}</p>}
        {state.error && (
          <p className="mt-6 text-sm text-danger">
            {state.error}{" "}
            {state.errorCode === "UNREACHABLE" && (
              <Button
                className="ml-2"
                size="sm"
                variant="secondary"
                disabled={state.status === "connecting" || starting || local.busy}
                onClick={() => void onCreate()}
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
