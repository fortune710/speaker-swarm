import { createContext, useContext, type ReactNode } from "react";
import { useRoom } from "./useRoom";

type RoomApi = ReturnType<typeof useRoom>;

const Ctx = createContext<RoomApi | null>(null);

export function RoomProvider({ children }: { children: ReactNode }) {
  const api = useRoom();
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useRoomContext(): RoomApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useRoomContext outside provider");
  return v;
}
