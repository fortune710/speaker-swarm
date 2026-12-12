import { evaluateMetrics, type SessionMetrics } from "@swarm/core";
import { PillButton } from "./ui/PillButton";
import { PanelCard } from "./ui/PanelCard";

export function MetricsOverlay({
  metrics,
  open,
  onClose,
  onExport,
}: {
  metrics: SessionMetrics;
  open: boolean;
  onClose: () => void;
  onExport: () => void;
}) {
  if (!open) return null;
  const rows = evaluateMetrics(metrics);
  return (
    <div
      className="fixed inset-0 z-40 grid place-items-start justify-center overflow-auto bg-black/55 pt-[10vh]"
      role="dialog"
      aria-label="Session metrics"
    >
      <PanelCard title="Session metrics" className="mx-4 mb-8 w-full max-w-md shadow-dialog">
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map((r) => (
            <li
              key={r.metric}
              className="flex items-center justify-between gap-3 rounded-md bg-elevated px-3 py-2"
            >
              <div>
                <div className="text-sm font-bold text-ink">{r.metric}</div>
                <div className="font-mono text-xs text-muted">
                  {r.value === undefined ? "—" : r.value.toFixed?.(2) ?? r.value}
                  {" / "}
                  {r.target}
                </div>
              </div>
              <div
                className={
                  r.pass === true
                    ? "text-accent"
                    : r.pass === false
                      ? "text-danger"
                      : "text-muted"
                }
              >
                {r.pass === true ? "pass" : r.pass === false ? "fail" : "n/a"}
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          <PillButton variant="secondary" onClick={onExport}>
            Export JSON
          </PillButton>
          <PillButton variant="outline" onClick={onClose}>
            Close
          </PillButton>
        </div>
      </PanelCard>
    </div>
  );
}
