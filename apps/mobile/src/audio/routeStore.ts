import type { AudioOutput, AudioRouteInfo } from "../../modules/swarm-audio";

export type RouteKind = "bluetooth" | "speaker" | "wired" | "other";

export interface RouteSummary {
  name: string;
  kind: RouteKind;
}

const ANDROID_BLUETOOTH = new Set(["7", "8", "26", "27", "30"]); // SCO, A2DP, BLE headset/speaker/broadcast
const ANDROID_WIRED = new Set(["3", "4", "11", "22"]); // headset, headphones, USB device, USB headset
const ANDROID_SPEAKER = new Set(["1", "2"]); // earpiece, built-in speaker
const IOS_BLUETOOTH = new Set(["BluetoothA2DPOutput", "BluetoothHFP", "BluetoothLE"]);
const IOS_WIRED = new Set(["Headphones", "USBAudio", "LineOut"]);
const IOS_SPEAKER = new Set(["Speaker", "Receiver"]);

function kindOf(platform: AudioRouteInfo["platform"], o: AudioOutput): RouteKind {
  const [bt, wired, speaker] =
    platform === "ios"
      ? [IOS_BLUETOOTH, IOS_WIRED, IOS_SPEAKER]
      : [ANDROID_BLUETOOTH, ANDROID_WIRED, ANDROID_SPEAKER];
  if (bt.has(o.type)) return "bluetooth";
  if (wired.has(o.type)) return "wired";
  if (speaker.has(o.type)) return "speaker";
  return "other";
}

const PRIORITY: RouteKind[] = ["bluetooth", "wired", "speaker", "other"];

/** The one output that matters: Bluetooth beats wired beats the built-in speaker. */
export function classifyRoute(info: AudioRouteInfo): RouteSummary {
  let best: RouteSummary | null = null;
  for (const o of info.outputs) {
    const kind = kindOf(info.platform, o);
    if (!best || PRIORITY.indexOf(kind) < PRIORITY.indexOf(best.kind)) best = { name: o.name, kind };
  }
  return best ?? { name: "No output", kind: "other" };
}

/**
 * Scheduler offset: the acoustic measurement (P1-12) is the truth; what the OS reports
 * is only a starting guess until a calibration has run.
 */
export function resolveOutputLatencyMs(v: { reportedMs: number | null; acousticMs: number | null }): number {
  const ok = (n: number | null): n is number => n !== null && Number.isFinite(n) && n >= 0;
  if (ok(v.acousticMs)) return v.acousticMs;
  if (ok(v.reportedMs)) return v.reportedMs;
  return 0;
}

export interface RouteSnapshot {
  route: RouteSummary;
  /** The output changed to, from or between Bluetooth devices since the user last answered. */
  needsRecalibration: boolean;
  /** What the OS says the route costs; a starting guess, not a measurement. */
  reportedLatencyMs: number | null;
}

export interface RouteSource {
  getRouteInfo(): AudioRouteInfo;
  getOutputLatencyMs(): number | null;
  onRouteChanged(listener: (route: AudioRouteInfo) => void): () => void;
}

export class RouteStore {
  private snapshot: RouteSnapshot;
  private listeners = new Set<(s: RouteSnapshot) => void>();
  private off: (() => void) | null = null;

  constructor(
    private readonly o: { source: RouteSource; onBluetoothLost?: (name: string) => void },
  ) {
    this.snapshot = {
      route: classifyRoute(o.source.getRouteInfo()),
      needsRecalibration: false,
      reportedLatencyMs: o.source.getOutputLatencyMs(),
    };
  }

  getSnapshot(): RouteSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (s: RouteSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  start(): void {
    this.off ??= this.o.source.onRouteChanged((info) => this.apply(info));
  }

  stop(): void {
    this.off?.();
    this.off = null;
  }

  dismissRecalibration(): void {
    if (this.snapshot.needsRecalibration) this.set({ ...this.snapshot, needsRecalibration: false });
  }

  /** The user chose to recalibrate: clears the prompt and says whether there was one. */
  acceptRecalibration(): boolean {
    const had = this.snapshot.needsRecalibration;
    this.dismissRecalibration();
    return had;
  }

  private apply(info: AudioRouteInfo): void {
    const prev = this.snapshot.route;
    const next = classifyRoute(info);
    const reportedLatencyMs = this.o.source.getOutputLatencyMs();
    if (prev.name === next.name && prev.kind === next.kind) {
      if (reportedLatencyMs !== this.snapshot.reportedLatencyMs) {
        this.snapshot = { ...this.snapshot, reportedLatencyMs };
      }
      return;
    }
    const btChanged = prev.kind === "bluetooth" || next.kind === "bluetooth";
    this.set({
      route: next,
      reportedLatencyMs,
      needsRecalibration: this.snapshot.needsRecalibration || btChanged,
    });
    if (prev.kind === "bluetooth" && next.kind !== "bluetooth") this.o.onBluetoothLost?.(prev.name);
  }

  private set(next: RouteSnapshot): void {
    this.snapshot = next;
    for (const l of [...this.listeners]) {
      try {
        l(next);
      } catch {
        // A bad subscriber must not break the store or its other subscribers.
      }
    }
  }
}
