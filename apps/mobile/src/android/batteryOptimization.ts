import { type OemHint, oemHintFor } from "./oemHints";

const STORAGE_KEY = "battery-prompt";

/** Android intent actions (string values of expo-intent-launcher's ActivityAction). */
export const IGNORE_BATTERY_OPTIMIZATION_SETTINGS =
  "android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS";
export const APPLICATION_DETAILS_SETTINGS = "android.settings.APPLICATION_DETAILS_SETTINGS";

export interface BatteryPromptOptions {
  platform: string;
  packageName: string;
  manufacturer: string | null | undefined;
  storage: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
  };
  /** True when the app is already exempt from battery optimization. */
  isIgnoringOptimizations: () => boolean;
  startActivity: (action: string, params?: { data?: string }) => Promise<unknown>;
}

export interface BatteryPrompt {
  hint: OemHint;
  shouldShow(): Promise<boolean>;
  /** "Not now": hide until the next time the app is opened. */
  snooze(): void;
  /** "Don't ask again": hide for good. */
  dontAskAgain(): Promise<void>;
  openSettings(): Promise<"battery" | "app-details" | "failed">;
}

/**
 * The one-time nudge to exempt Swarm Speaker from battery optimization so
 * playback survives long screen-off sessions. It deep-links to settings (the
 * user makes the change); it never uses the REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
 * permission, which Play restricts.
 */
export function createBatteryPrompt(opts: BatteryPromptOptions): BatteryPrompt {
  let snoozed = false;

  return {
    hint: oemHintFor(opts.manufacturer),
    snooze() {
      snoozed = true;
    },
    async dontAskAgain() {
      await opts.storage.set(STORAGE_KEY, "never");
    },
    async shouldShow() {
      if (opts.platform !== "android" || snoozed) return false;
      if (opts.isIgnoringOptimizations()) return false;
      return (await opts.storage.get(STORAGE_KEY)) === null;
    },
    async openSettings() {
      let result: "battery" | "app-details";
      try {
        await opts.startActivity(IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
        result = "battery";
      } catch {
        try {
          await opts.startActivity(APPLICATION_DETAILS_SETTINGS, {
            data: `package:${opts.packageName}`,
          });
          result = "app-details";
        } catch {
          return "failed";
        }
      }
      await opts.storage.set(STORAGE_KEY, "opened");
      return result;
    },
  };
}
