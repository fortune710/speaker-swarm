export interface TauriGlobalLike {
  __TAURI_INTERNALS__?: unknown;
}

/** True when running inside the Tauri webview (desktop or mobile shell). */
export function isTauriRuntime(g: TauriGlobalLike | undefined): boolean {
  return g !== undefined && g !== null && "__TAURI_INTERNALS__" in g;
}
