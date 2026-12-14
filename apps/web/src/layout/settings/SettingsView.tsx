import type { SessionMetrics } from "@swarm/core";
import { LocalizationField } from "./LocalizationField";
import { MetricsPanel } from "./MetricsPanel";
import { LiveSourceCard } from "./LiveSourceCard";
import type { LiveHostState } from "../../audio/LiveHostSession";
import type { TabCaptureSupport } from "../../audio/TabAudioCapture";

/** Settings page; replaces the room details in the main column. */
export function SettingsView({
  roomTitle,
  metrics,
  onLocalizationError,
  onExportMetrics,
  live,
}: {
  roomTitle: string;
  metrics: SessionMetrics;
  onLocalizationError: (meters: number | undefined) => void;
  onExportMetrics: () => void;
  live: {
    support: TabCaptureSupport;
    state: LiveHostState;
    onStartTab: () => void;
    onStartNative?: () => void;
    onRetry?: () => void;
    onStop: () => void;
    onDelay: (ms: number) => void;
  };
}) {
  return (
    <>
      <header>
        <div className="text-xs font-bold text-near-white">{roomTitle}</div>
        <h1 className="m-0 mt-0.5 text-[34px] font-extrabold leading-[1.1] tracking-[-0.8px] text-ink">
          Settings
        </h1>
      </header>
      <LiveSourceCard {...live} />
      <LocalizationField
        value={metrics.localizationErrorM}
        onChange={onLocalizationError}
      />
      <MetricsPanel metrics={metrics} onExport={onExportMetrics} />
    </>
  );
}
