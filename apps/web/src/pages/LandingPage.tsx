import { useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useRoomContext } from "../hooks/RoomProvider";
import { getSignalingClient } from "../signaling/SignalingClient";

export function LandingPage() {
  const { state, createRoom } = useRoomContext();
  const navigate = useNavigate();

  // Preconnect WebSocket on landing load
  useEffect(() => {
    void getSignalingClient().connect();
  }, []);

  useEffect(() => {
    if (state.status === "joined" && state.session?.role === "host") {
      navigate(`/host/${state.session.code}`, { replace: true });
    }
  }, [state.status, state.session, navigate]);

  return (
    <section className="hero">
      <div>
        <h1 className="brand">
          Swarm <span>Speaker</span>
        </h1>
        <p>
          Turn every phone in the room into a synchronized speaker. Create a
          room, share the code, and hit play.
        </p>
        <div className="cta">
          <button
            className="btn"
            disabled={state.status === "connecting"}
            onClick={() => void createRoom()}
          >
            {state.status === "connecting" ? "Creating…" : "Create room"}
          </button>
          <Link className="btn secondary" to="/join">
            Join room
          </Link>
        </div>
        {state.error && (
          <p className="error">
            {state.error}{" "}
            {state.errorCode === "UNREACHABLE" && (
              <button className="btn secondary" onClick={() => void createRoom()}>
                Retry
              </button>
            )}
          </p>
        )}
      </div>
    </section>
  );
}
