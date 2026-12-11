import { evaluateMetrics, type SessionMetrics } from "@swarm/core";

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
    <div className="metrics-overlay" role="dialog" aria-label="Session metrics">
      <div className="panel" style={{ maxWidth: 420, margin: "1rem auto" }}>
        <h3 style={{ marginTop: 0 }}>Session metrics</h3>
        <ul className="node-list">
          {rows.map((r) => (
            <li key={r.metric}>
              <div>
                <div>{r.metric}</div>
                <div className="role-tag">
                  {r.value === undefined ? "—" : r.value.toFixed?.(2) ?? r.value}
                  {" / "}
                  {r.target}
                </div>
              </div>
              <div className={r.pass === true ? "ok" : r.pass === false ? "error" : "muted"}>
                {r.pass === true ? "pass" : r.pass === false ? "fail" : "n/a"}
              </div>
            </li>
          ))}
        </ul>
        <div className="cta" style={{ marginTop: "1rem" }}>
          <button className="btn secondary" onClick={onExport}>
            Export JSON
          </button>
          <button className="btn secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
