import { Navigate, Route, Routes } from "react-router-dom";
import { RoomProvider, useRoomContext } from "./hooks/RoomProvider";
import { HostLobby } from "./pages/HostLobby";
import { JoinPage } from "./pages/JoinPage";
import { LandingPage } from "./pages/LandingPage";
import { coreSmoke } from "@swarm/core";

function SmokeBadge() {
  return (
    <span style={{ display: "none" }} data-core-smoke={coreSmoke()}>
      {coreSmoke()}
    </span>
  );
}

export function App() {
  return (
    <RoomProvider>
      <div className="app-shell">
        <SmokeBadge />
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/host/:code" element={<HostLobby />} />
          <Route path="/join" element={<JoinPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
    </RoomProvider>
  );
}

export { useRoomContext };
