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
  /** Capture works with a limitation (e.g. own audio can't be excluded on this Windows build). */
  onWarning?(message: string): void;
}

export function getTauri(g: { __TAURI__?: unknown }): TauriGlobal | null {
  const t = g.__TAURI__ as Partial<TauriGlobal> | undefined;
  return t?.core?.invoke && t.core.Channel && t.event?.listen ? (t as TauriGlobal) : null;
}

const STATES: readonly string[] = ["idle", "needs-permission", "capturing", "recovering", "no-device"];

function toBytes(d: unknown): Uint8Array | null {
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  if (Array.isArray(d) && d.every((n) => typeof n === "number")) return Uint8Array.from(d as number[]);
  return null;
}

const isLevel = (p: unknown): p is CaptureLevel =>
  !!p && typeof p === "object" && typeof (p as CaptureLevel).rmsDb === "number" && typeof (p as CaptureLevel).peakDb === "number";

const isPrompt = (p: unknown): p is CapturePrompt =>
  !!p && typeof p === "object" && typeof (p as CapturePrompt).title === "string" && typeof (p as CapturePrompt).body === "string";

export class NativeCapture {
  private unlisten: Array<() => void> = [];
  private isActive = false;

  constructor(
    private readonly tauri: TauriGlobal,
    private readonly hostNowMs: () => number,
    private readonly perfNow: () => number = () => performance.now(),
  ) {}

  get active(): boolean {
    return this.isActive;
  }

  async supported(): Promise<boolean> {
    return (await this.tauri.core.invoke("capture_supported")) === true;
  }

  async listSources(): Promise<CaptureSource[]> {
    return ((await this.tauri.core.invoke("capture_list_sources")) as CaptureSource[]) ?? [];
  }

  async start(h: NativeCaptureHandlers, device?: string): Promise<void> {
    await this.release();
    // Map the capture clock to the room clock: sample both ends of the round trip and
    // take the midpoint, so IPC latency (not its direction) is the only error.
    const t0 = this.perfNow();
    const rust = (await this.tauri.core.invoke("capture_clock")) as number;
    const t1 = this.perfNow();
    const offsetMs = this.hostNowMs() - (t1 - t0) / 2 - rust;

    const ev = this.tauri.event;
    this.unlisten = await Promise.all([
      ev.listen("capture://level", (e) => {
        if (isLevel(e.payload)) h.onLevel(e.payload);
      }),
      ev.listen("capture://state", (e) => {
        if (typeof e.payload === "string" && STATES.includes(e.payload)) h.onState(e.payload as CaptureState);
      }),
      ev.listen("capture://prompt", (e) => {
        if (e.payload === null) h.onPrompt(null);
        else if (isPrompt(e.payload)) h.onPrompt(e.payload);
      }),
      ev.listen("capture://warning", (e) => {
        if (typeof e.payload === "string") h.onWarning?.(e.payload);
      }),
    ]);
    const channel = new this.tauri.core.Channel();
    channel.onmessage = (d) => {
      const b = toBytes(d);
      if (b) h.onFrame(b);
    };
    try {
      await this.tauri.core.invoke("capture_start", { offsetMs, device: device ?? null, onFrame: channel });
    } catch (e) {
      this.dropListeners();
      throw new Error(typeof e === "string" ? e : (e as Error).message);
    }
    this.isActive = true;
  }

  async selectSource(id: string | null): Promise<void> {
    if (this.isActive) await this.tauri.core.invoke("capture_select_source", { id });
  }

  async stop(): Promise<void> {
    if (!this.isActive) return;
    await this.release();
  }

  private dropListeners(): void {
    for (const u of this.unlisten.splice(0)) u();
  }

  private async release(): Promise<void> {
    this.dropListeners();
    if (this.isActive) {
      this.isActive = false;
      await this.tauri.core.invoke("capture_stop");
    }
  }
}
