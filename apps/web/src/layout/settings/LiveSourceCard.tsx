import type { LiveHostState } from "../../audio/LiveHostSession";
import type { TabCaptureSupport } from "../../audio/TabAudioCapture";
import { Button } from "@/components/ui/Button";

/** Host control for live audio sources (DEF-221/222). */
export function LiveSourceCard({
  support,
  state,
  onStartTab,
  onStartNative,
  onRetry,
  onStop,
  onDelay,
}: {
  support: TabCaptureSupport;
  state: LiveHostState;
  onStartTab: () => void;
  onStartNative?: () => void;
  onRetry?: () => void;
  onStop: () => void;
  onDelay: (ms: number) => void;
}) {
  return (
    <section id="panel-live" className="rounded-lg bg-surface-2 p-4" aria-label="Live audio source">
      <h2 className="m-0 text-xl font-bold tracking-[-0.3px] text-ink">Live audio</h2>
      <p className="mt-1 text-xs text-near-white">
        Stream a browser tab to every speaker, in sync.
      </p>

      {state.nativeAvailable && onStartNative && !state.live && (
        <div className="mt-3">
          <Button size="sm" onClick={onStartNative}>
            Capture system audio
          </Button>
        </div>
      )}
      {state.prompt && (
        <div role="alert" className="mt-3 rounded bg-black p-3 text-xs text-ink">
          <strong>{state.prompt.title}</strong>
          <p className="mt-1">{state.prompt.body}</p>
          {state.prompt.deepLink && (
            <a className="mt-2 inline-block underline" href={state.prompt.deepLink}>
              {state.prompt.actionLabel}
            </a>
          )}
          {onRetry && (
            <Button size="sm" variant="ghost" className="mt-2 ml-2" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      )}
      {state.captureState === "recovering" && (
        <p role="status" className="mt-2 text-xs text-amber-300">
          Audio device changed, reconnecting…
        </p>
      )}
      {state.captureState === "no-device" && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          No audio output device found.
        </p>
      )}

      {state.live || support.supported ? (
        <div className="mt-3 flex items-center gap-2">
          {state.live ? (
            <Button size="sm" variant="ghost" onClick={onStop}>
              Stop sharing
            </Button>
          ) : (
            <Button size="sm" onClick={onStartTab}>
              Share tab audio
            </Button>
          )}
        </div>
      ) : (
        // The option is hidden; the reason is shown instead of a dead button.
        <p role="note" className="mt-3 text-xs text-near-white">
          {support.message}
        </p>
      )}

      {state.error && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          {state.error}
        </p>
      )}
      {state.warning && (
        <p role="status" className="mt-2 text-xs text-amber-300">
          {state.warning}
        </p>
      )}

      <div className="mt-3">
        <label className="flex items-center justify-between text-xs font-bold text-ink" htmlFor="playout-delay">
          <span>Playout delay</span>
          <output htmlFor="playout-delay">{state.playoutDelayMs} ms</output>
        </label>
        <input
          id="playout-delay"
          type="range"
          min={150}
          max={500}
          step={10}
          value={state.playoutDelayMs}
          onChange={(e) => onDelay(Number(e.target.value))}
          className="w-full"
        />
        <p className="mt-1 text-[11px] text-near-white">
          Higher is steadier on poor networks; lower is closer to live. Default 250 ms.
        </p>
      </div>

      <div
        className="mt-3 h-1.5 overflow-hidden rounded bg-black"
        role="meter"
        aria-label="Source level"
        aria-valuemin={0}
        aria-valuemax={1}
        aria-valuenow={Number(state.level.toFixed(2))}
      >
        <div className="h-full bg-green-400" style={{ width: `${Math.min(100, state.level * 100)}%` }} />
      </div>
    </section>
  );
}
