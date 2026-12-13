import { Navigate, Route, Routes } from "react-router-dom";
import { RoomProvider, useRoomContext } from "./hooks/RoomProvider";
import { ToastProvider } from "./hooks/ToastProvider";
import { HostLobby } from "./pages/HostLobby";
import { JoinPage } from "./pages/JoinPage";
import { LandingPage } from "./pages/LandingPage";
import { StartPage } from "./pages/StartPage";
import { coreSmoke } from "@swarm/core";

function SmokeBadge() {
  return (
    <span className="hidden" data-core-smoke={coreSmoke()}>
      {coreSmoke()}
    </span>
  );
}

export function App() {
  return (
    <RoomProvider>
      <ToastProvider>
      <div className="min-h-dvh">
        <SmokeBadge />
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/start" element={<StartPage />} />
          <Route path="/host/:code" element={<HostLobby />} />
          <Route path="/join" element={<JoinPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
      </ToastProvider>
    </RoomProvider>
  );
}

export { useRoomContext };
