/** Native (Tauri) system-audio capture bridge (DEF-218/219/220). Desktop app only. */

export interface TauriGlobal {
  core: {
    invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
    Channel: new () => { onmessage: (data: unknown) => void };
  };
  event: {
    listen(name: string, cb: (e: { payload: unknown }) => void): Promise<() => void>;
  };
}

export interface CaptureSource {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface CaptureLevel {
  rmsDb: number;
  peakDb: number;
  clipping: boolean;
}

export interface CapturePrompt {
  title: string;
  body: string;
  actionLabel: string;
  deepLink: string | null;
}

export type CaptureState = "idle" | "needs-permission" | "capturing" | "recovering" | "no-device";

export interface NativeCaptureHandlers {
  onFrame(bytes: Uint8Array): void;
  onLevel(l: CaptureLevel): void;
  onState(s: CaptureState): void;
  onPrompt(p: CapturePrompt | null): void;
}

export function getTauri(g: { __TAURI__?: unknown }): TauriGlobal | null {
  const t = g.__TAURI__ as Partial<TauriGlobal> | undefined;
  return t?.core?.invoke && t.core.Channel && t.event?.listen ? (t as TauriGlobal) : null;
}

export class NativeCapture {
  constructor(
    _tauri: TauriGlobal,
    _hostNowMs: () => number,
    _perfNow?: () => number,
  ) {}
  async supported(): Promise<boolean> {
    throw new Error("not implemented");
  }
  async listSources(): Promise<CaptureSource[]> {
    throw new Error("not implemented");
  }
  async start(_h: NativeCaptureHandlers, _device?: string): Promise<void> {
    throw new Error("not implemented");
  }
  async selectSource(_id: string | null): Promise<void> {
    throw new Error("not implemented");
  }
  async stop(): Promise<void> {
    throw new Error("not implemented");
  }
  get active(): boolean {
    throw new Error("not implemented");
  }
}
