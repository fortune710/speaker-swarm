import { evaluateMetrics, type SessionMetrics } from "@swarm/core";
import { Button } from "@/components/ui/Button";
import { PanelCard } from "@/components/ui/PanelCard";
import { cn } from "@/lib/utils";

/** Session metrics versus targets, shown inline on the Settings page. */
export function MetricsPanel({
  metrics,
  onExport,
}: {
  metrics: SessionMetrics;
  onExport: () => void;
}) {
  const rows = evaluateMetrics(metrics);
  return (
    <PanelCard
      id="panel-metrics"
      title="Session metrics"
      action={
        <Button size="sm" variant="outline" onClick={onExport}>
          Export JSON
        </Button>
      }
    >
      <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 xl:grid-cols-2">
        {rows.map((r) => (
          <li
            key={r.metric}
            className="flex items-center justify-between gap-3 rounded-md bg-elevated px-3 py-2"
          >
            <div className="min-w-0">
              <div className="truncate text-sm font-bold text-ink">{r.metric}</div>
              <div className="font-mono text-xs text-muted">
                {r.value === undefined ? "—" : r.value.toFixed?.(2) ?? r.value}
                {" / "}
                {r.target}
              </div>
            </div>
            <div
              className={cn(
                "text-xs font-bold uppercase tracking-wider",
                r.pass === true && "text-accent",
                r.pass === false && "text-danger",
                r.pass === undefined && "text-muted",
              )}
            >
              {r.pass === true ? "pass" : r.pass === false ? "fail" : "n/a"}
            </div>
          </li>
        ))}
      </ul>
    </PanelCard>
  );
}
