export interface TauriGlobalLike {
  __TAURI_INTERNALS__?: unknown;
}

/** True when running inside the Tauri webview (desktop or mobile shell). */
export function isTauriRuntime(_g: TauriGlobalLike | undefined): boolean {
  throw new Error("not implemented: DEF-223 isTauriRuntime");
}
