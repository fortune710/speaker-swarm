import type { PresenceNode } from "@swarm/core";
import { clsx } from "clsx";
import { PillButton } from "../components/ui/PillButton";
import { PanelCard } from "../components/ui/PanelCard";
import { StatusPill } from "../components/ui/StatusPill";

const BT_BRIDGE_MS = 80;

export function SpeakersCard({
  nodes,
  latencyByNode,
  isHost,
  muted,
  soloId,
  onMute,
  onSolo,
  onTrim,
  onSetRole,
  onAdd,
}: {
  nodes: PresenceNode[];
  latencyByNode: Record<
    string,
    { measuredOutputLatencyMs: number; delayTrimMs: number; skewWarning: boolean }
  >;
  isHost: boolean;
  muted: Set<string>;
  soloId: string | null;
  onMute: (nodeId: string) => void;
  onSolo: (nodeId: string) => void;
  onTrim: (nodeId: string, delayTrimMs: number) => void;
  onSetRole: (nodeId: string, role: "controller" | "node") => void;
  onAdd: () => void;
}) {
  return (
    <PanelCard
      id="panel-devices"
      title={`Speakers · ${nodes.length}`}
      action={
        <PillButton size="sm" variant="outline" onClick={onAdd}>
          + Add
        </PillButton>
      }
    >
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {nodes.map((n) => {
          const lat = latencyByNode[n.nodeId];
          const latencyMs = lat?.measuredOutputLatencyMs ?? n.outputLatencyMs ?? 0;
          const isBt = latencyMs >= BT_BRIDGE_MS;
          const isMuted = muted.has(n.nodeId);
          const isSolo = soloId === n.nodeId;
          const level = Math.min(
            100,
            Math.max(8, 18 + (latencyMs > 0 ? 40 : 20) + (n.connected ? 25 : 0)),
          );

          return (
            <li
              key={n.nodeId}
              className="rounded-md bg-elevated p-3"
            >
              <div className="flex items-start gap-3">
                <div
                  className={clsx(
                    "flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                    n.role === "host"
                      ? "bg-accent text-on-accent"
                      : "bg-hover text-ink",
                  )}
                  aria-hidden
                >
                  {n.role[0]!.toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold text-ink">
                    {n.displayName ?? n.nodeId.slice(0, 8)}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <StatusPill tone="neutral">{n.role}</StatusPill>
                    {lat && (
                      <StatusPill tone={lat.skewWarning ? "warn" : "neutral"} mono>
                        {Math.round(latencyMs)} ms
                      </StatusPill>
                    )}
                    {isBt && (
                      <StatusPill tone="info">BT bridge</StatusPill>
                    )}
                    {n.health && n.health !== "ok" && (
                      <StatusPill tone="warn">{n.health}</StatusPill>
                    )}
                    {n.calibrated && <StatusPill tone="ok">calibrated</StatusPill>}
                  </div>

                  <div className="mt-2 h-1.5 overflow-hidden rounded-pill bg-canvas">
                    <div
                      className={clsx(
                        "h-full rounded-pill transition-all",
                        isMuted ? "bg-faint w-[8%]" : "bg-accent",
                      )}
                      style={isMuted ? undefined : { width: `${level}%` }}
                    />
                  </div>

                  {isHost && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <PillButton
                        size="sm"
                        active={isMuted}
                        onClick={() => onMute(n.nodeId)}
                      >
                        Mute
                      </PillButton>
                      <PillButton
                        size="sm"
                        active={isSolo}
                        onClick={() => onSolo(n.nodeId)}
                      >
                        Solo
                      </PillButton>
                      {n.role !== "host" &&
                        (n.role !== "controller" ? (
                          <PillButton
                            size="sm"
                            variant="ghost"
                            onClick={() => onSetRole(n.nodeId, "controller")}
                          >
                            Co-control
                          </PillButton>
                        ) : (
                          <PillButton
                            size="sm"
                            variant="ghost"
                            onClick={() => onSetRole(n.nodeId, "node")}
                          >
                            Demote
                          </PillButton>
                        ))}
                    </div>
                  )}

                  {isHost && (
                    <label className="mt-2 block text-xs text-muted">
                      Latency / BT trim ±50 ms
                      <input
                        type="range"
                        className="mt-1 w-full accent-accent"
                        min={-50}
                        max={50}
                        step={1}
                        value={lat?.delayTrimMs ?? 0}
                        onChange={(e) =>
                          onTrim(n.nodeId, Number(e.target.value))
                        }
                      />
                      <span className="font-mono text-near-white">
                        {(lat?.delayTrimMs ?? 0) > 0 ? "+" : ""}
                        {lat?.delayTrimMs ?? 0} ms
                      </span>
                    </label>
                  )}
                </div>
              </div>
            </li>
          );
        })}
        {nodes.length === 0 && (
          <li className="rounded-md bg-elevated p-4 text-sm text-muted">
            Waiting for devices to join…
          </li>
        )}
      </ul>
    </PanelCard>
  );
}

export function countBluetoothBridges(
  latencyByNode: Record<string, { measuredOutputLatencyMs: number }>,
): number {
  return Object.values(latencyByNode).filter(
    (l) => l.measuredOutputLatencyMs >= BT_BRIDGE_MS,
  ).length;
}
