import { Navigate, Route, Routes } from "react-router-dom";
import { RoomProvider, useRoomContext } from "./hooks/RoomProvider";
import { ToastProvider } from "./hooks/ToastProvider";
import { useEffect } from "react";
import { localModeReady } from "./hooks/useLocalMode";
import { useTauriRuntime } from "./hooks/useTauriRuntime";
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
  // The desktop app has no marketing site: open straight on create/join.
  const isTauri = useTauriRuntime();
  useEffect(() => {
    void localModeReady();
  }, []);
  return (
    <RoomProvider>
      <ToastProvider>
      <div className="min-h-dvh">
        <SmokeBadge />
        <Routes>
          <Route
            path="/"
            element={isTauri ? <Navigate to="/start" replace /> : <LandingPage />}
          />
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
