// Background playback helpers for a browser node (stubs: behaviour comes after the tests).

export interface AudioElementLike {
  src: string;
  loop: boolean;
  play(): Promise<void>;
  pause(): void;
  removeAttribute(name: string): void;
}

export interface MediaSessionLike {
  metadata: unknown;
  setActionHandler(action: string, handler: (() => void) | null): void;
}

export interface CtxLike {
  state: string;
  resume(): Promise<void>;
  addEventListener(type: "statechange", cb: () => void): void;
  removeEventListener(type: "statechange", cb: () => void): void;
}

export interface DocLike {
  visibilityState: string;
  addEventListener(type: "visibilitychange", cb: () => void): void;
  removeEventListener(type: "visibilitychange", cb: () => void): void;
}

/** One second of 8 kHz mono 8-bit silence as a WAV data URL (0x80 is zero for unsigned 8-bit). */
export function silentWavDataUrl(): string {
  const rate = 8000;
  const n = rate;
  const bytes = new Uint8Array(44 + n).fill(0x80);
  const v = new DataView(bytes.buffer);
  const tag = (at: number, t: string) => [...t].forEach((c, i) => bytes.set([c.charCodeAt(0)], at + i));
  tag(0, "RIFF");
  v.setUint32(4, 36 + n, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate, true); // byte rate
  v.setUint16(32, 1, true); // block align
  v.setUint16(34, 8, true); // bits per sample
  tag(36, "data");
  v.setUint32(40, n, true);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:audio/wav;base64,${btoa(bin)}`;
}

/**
 * Play a silent looping track so the browser treats the tab as media and keeps it alive when the
 * screen locks. Must be started from a user gesture; a refused play() is ignored.
 */
export function startKeepAlive(create: () => AudioElementLike): { stop: () => void } {
  const el = create();
  el.loop = true;
  el.src = silentWavDataUrl();
  void el.play().catch(() => undefined);
  return {
    stop: () => {
      el.pause();
      el.removeAttribute("src");
    },
  };
}

/** Show the room as a player on the lock screen, with play and pause. No-op without Media Session. */
export function setupMediaSession(
  ms: MediaSessionLike | undefined,
  makeMetadata: (init: { title: string; artist: string }) => unknown,
  meta: { title: string; artist: string },
  handlers: { onPlay: () => void; onPause: () => void },
): () => void {
  if (!ms) return () => undefined;
  ms.metadata = makeMetadata(meta);
  ms.setActionHandler("play", handlers.onPlay);
  ms.setActionHandler("pause", handlers.onPause);
  return () => {
    ms.setActionHandler("play", null);
    ms.setActionHandler("pause", null);
  };
}

/**
 * Bring a suspended or interrupted AudioContext back when the tab is visible again or the system
 * hands the audio back. `onBlocked(true)` means the browser refused, so the page should ask for a tap.
 */
export function installContextResumer(
  ctx: CtxLike,
  doc: DocLike,
  onBlocked: (blocked: boolean) => void,
): () => void {
  const check = () => {
    if (doc.visibilityState !== "visible") return;
    if (ctx.state === "running") {
      onBlocked(false);
      return;
    }
    ctx
      .resume()
      .catch(() => undefined)
      .then(() => onBlocked(ctx.state !== "running"));
  };
  doc.addEventListener("visibilitychange", check);
  ctx.addEventListener("statechange", check);
  return () => {
    doc.removeEventListener("visibilitychange", check);
    ctx.removeEventListener("statechange", check);
  };
}
