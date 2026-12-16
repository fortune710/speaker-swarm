import type { PresenceNode } from "@swarm/core";
import { PlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { PanelCard } from "@/components/ui/PanelCard";
import {
  BT_BRIDGE_MS,
  SpeakerRow,
  isBluetoothNode,
  type DevicePatch,
  type NodeLatency,
} from "./SpeakerRow";

export function SpeakersCard({
  nodes,
  latencyByNode,
  isHost,
  onSetRole,
  onSetDevice,
  onNormalize,
  onCalibrateDevice,
  canCalibrateDevice,
  onAdd,
}: {
  nodes: PresenceNode[];
  latencyByNode: Record<string, NodeLatency>;
  isHost: boolean;
  onSetRole: (nodeId: string, role: "controller" | "node") => void;
  onSetDevice: (nodeId: string, patch: DevicePatch) => void;
  /** Host: turn louder speakers down to match the quietest. */
  onNormalize: () => void;
  /** Quick-calibrate one device; omit when the room has not been calibrated yet. */
  onCalibrateDevice?: (nodeId: string) => void;
  /** Quick calibration needs two other placed speakers to listen; false hides the button for that one. */
  canCalibrateDevice?: (nodeId: string) => boolean;
  onAdd: () => void;
}) {
  return (
    <PanelCard
      id="panel-devices"
      className="gap-1.5 py-3"
      contentClassName="px-2.5"
      title={
        <>
          Speakers <span className="font-normal text-muted">· {nodes.length}</span>
        </>
      }
      action={
        <div className="flex items-center gap-1.5">
          {isHost && nodes.length >= 2 && (
            <Button
              size="sm"
              variant="outline"
              title="Turn louder speakers down so they all sound equally loud (uses the last calibration)"
              onClick={onNormalize}
            >
              Match volumes
            </Button>
          )}
          <Button size="sm" variant="outline" icon={<PlusIcon size={14} />} onClick={onAdd}>
            Add
          </Button>
        </div>
      }
    >
      <ul className="m-0 flex list-none flex-col p-0">
        {nodes.map((n) => {
          const lat = latencyByNode[n.nodeId];
          const latencyMs = lat?.measuredOutputLatencyMs ?? n.outputLatencyMs ?? 0;
          return (
            <SpeakerRow
              key={n.nodeId}
              node={n}
              latency={lat}
              isBt={isBluetoothNode(n, latencyMs)}
              isHost={isHost}
              onSetRole={(role) => onSetRole(n.nodeId, role)}
              onSetDevice={(patch) => onSetDevice(n.nodeId, patch)}
              onCalibrate={
                onCalibrateDevice && (canCalibrateDevice?.(n.nodeId) ?? true)
                  ? () => onCalibrateDevice(n.nodeId)
                  : undefined
              }
            />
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
  nodes: Array<{ nodeId: string }>,
  latencyByNode: Record<string, { measuredOutputLatencyMs: number }>,
): number {
  return nodes.filter((n) => {
    const lat = latencyByNode[n.nodeId];
    return lat !== undefined && lat.measuredOutputLatencyMs >= BT_BRIDGE_MS;
  }).length;
}
