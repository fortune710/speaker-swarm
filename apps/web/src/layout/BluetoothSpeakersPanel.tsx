import { PanelCard } from "../components/ui/PanelCard";
import { Button } from "../components/ui/Button";
import { usePlatform } from "../hooks/usePlatform";
import { useTauriRuntime } from "../hooks/useTauriRuntime";
import { canUseNativeOutput, NUDGE_STEP_MS } from "../lib/nativeOutput";
import type { PlatformInfo } from "../lib/platform";
import type { OutputEndpoint } from "../lib/tauriBridge";

export interface BluetoothSpeakersPanelProps {
  endpoints: OutputEndpoint[];
  selected: string[];
  /** Per-speaker delay in ms (how late it sounds on its own). */
  offsets: Record<string, number>;
  running: boolean;
  error?: string | null;
  onToggle: (id: string) => void;
  onStart: () => void;
  onStop: () => void;
  onOffset: (id: string, offsetMs: number) => void;
  /** Override for tests; defaults to usePlatform(). */
  platform?: PlatformInfo;
}

/**
 * Desktop-only: play what this computer is playing to several speakers at once, each with
 * its own delay. Renders nothing on web and mobile (a browser can only use one output).
 */
export function BluetoothSpeakersPanel({
  endpoints,
  selected,
  offsets,
  running,
  error,
  onToggle,
  onStart,
  onStop,
  onOffset,
  platform,
}: BluetoothSpeakersPanelProps) {
  const isTauri = useTauriRuntime();
  const detected = usePlatform();
  const { os } = platform ?? detected;
  if (!canUseNativeOutput({ isTauri, os })) return null;

  return (
    <PanelCard id="panel-bluetooth" title="Bluetooth speakers">
      <p className="m-0 mb-3 text-sm text-muted">
        Play your computer&apos;s system audio to several speakers at once. Pair each speaker in your
        computer&apos;s Bluetooth settings first, and start system audio hosting so there is something
        to play.
      </p>
      {endpoints.length === 0 ? (
        <p className="text-sm text-muted">
          No outputs found. Pair a speaker in your computer&apos;s Bluetooth settings and it will appear here.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {endpoints.map((e) => {
            const on = selected.includes(e.id);
            const delay = offsets[e.id] ?? 0;
            return (
              <li key={e.id} className="flex flex-wrap items-center gap-3 rounded-md border border-border-light px-3 py-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={running}
                    onChange={() => onToggle(e.id)}
                  />
                  <span className="truncate">{e.name}</span>
                  {e.bluetooth && <span className="rounded-full bg-elevated px-2 py-0.5 text-xs text-muted">Bluetooth</span>}
                </label>
                {on && (
                  <div className="flex items-center gap-1 text-xs text-muted">
                    <button
                      type="button"
                      aria-label={`Decrease delay for ${e.name}`}
                      className="rounded border border-border-light px-2 py-0.5"
                      onClick={() => onOffset(e.id, Math.max(0, delay - NUDGE_STEP_MS))}
                    >
                      −
                    </button>
                    <span className="min-w-14 text-center tabular-nums">{Math.round(delay)} ms</span>
                    <button
                      type="button"
                      aria-label={`Increase delay for ${e.name}`}
                      className="rounded border border-border-light px-2 py-0.5"
                      onClick={() => onOffset(e.id, delay + NUDGE_STEP_MS)}
                    >
                      +
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      <div className="mt-3">
        {running ? (
          <Button variant="secondary" onClick={onStop}>
            Stop
          </Button>
        ) : (
          <Button variant="primary" disabled={selected.length === 0} onClick={onStart}>
            Play to selected speakers
          </Button>
        )}
      </div>
    </PanelCard>
  );
}
