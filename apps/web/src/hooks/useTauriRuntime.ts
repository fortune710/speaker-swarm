import { useState } from "react";
import { isTauriRuntime, type TauriGlobalLike } from "../lib/tauri";

/**
 * True inside the Tauri runtime; false in a plain browser and on the server.
 * Tauri injects its internals before any page script runs, so one read is
 * enough. This says "desktop shell vs web", not which OS: use `usePlatform`.
 */
export function useTauriRuntime(): boolean {
  const [isTauri] = useState(() => isTauriRuntime(globalThis as TauriGlobalLike));
  return isTauri;
}
