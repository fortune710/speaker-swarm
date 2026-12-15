import type { PresenceNode } from "@swarm/core";
import { DeviceTypeIcon, type DeviceKind } from "@/components/icons";
import { Meter } from "@/components/ui/Meter";
import { cn } from "@/lib/utils";

/** Output latency at or above this reads as a Bluetooth bridge. */
export const BT_BRIDGE_MS = 80;

export interface NodeLatency {
  measuredOutputLatencyMs: number;
  delayTrimMs: number;
  skewWarning: boolean;
}

/** The protocol carries no device type, so infer a glyph from role/latency. */
export function deviceKindFor(node: PresenceNode, isBt: boolean): DeviceKind {
  if (isBt || node.speakerType === "bluetooth_speaker") return "speaker";
  if (node.role === "host") return "laptop";
  return "phone";
}

/** A speaker the host drives natively, or any node whose delay looks like a Bluetooth bridge. */
export function isBluetoothNode(node: PresenceNode, latencyMs: number): boolean {
  return node.speakerType === "bluetooth_speaker" || latencyMs >= BT_BRIDGE_MS;
}

export function roleLabel(node: PresenceNode, isBt: boolean): string {
  if (node.speakerType === "bluetooth_speaker") return "Bluetooth speaker";
  if (isBt) return "BT bridge";
  if (node.role === "host") return "Host";
  if (node.role === "controller") return "Co-controller";
  return "Speaker node";
}

/** Mute / Solo circle. Not supported by the audio engine yet, so inert. */
function MuteSoloButton({ letter, label }: { letter: "M" | "S"; label: string }) {
  return (
    <button
      type="button"
      disabled
      aria-label={`${label} (coming soon)`}
      title={`${label} · coming soon`}
      className="h-[22px] w-[22px] cursor-not-allowed rounded-full text-[10px] font-bold text-muted opacity-60 shadow-[inset_0_0_0_1px_var(--color-border)]"
    >
      {letter}
    </button>
  );
}

/** One speaker line, following the mockup's `.spk` row. */
export function SpeakerRow({
  node,
  latency,
  isBt,
  isHost,
  onSetRole,
}: {
  node: PresenceNode;
  latency?: NodeLatency;
  isBt: boolean;
  isHost: boolean;
  onSetRole: (role: "controller" | "node") => void;
}) {
  const latencyMs = latency?.measuredOutputLatencyMs ?? node.outputLatencyMs ?? 0;
  const level =
    Math.min(100, Math.max(8, 18 + (latencyMs > 0 ? 40 : 20) + (node.connected ? 25 : 0))) / 100;
  const canToggleRole = isHost && node.role !== "host";

  return (
    <li className="group flex items-center gap-2.5 rounded-[6px] px-1.5 py-[5px] transition-colors hover:bg-elevated">
      <div
        className={cn(
          "grid h-[34px] w-[34px] flex-none place-items-center rounded-full",
          node.role === "host" ? "bg-white text-black" : "bg-elevated text-ink group-hover:bg-[#2a2a2a]",
          isBt && "text-info",
        )}
      >
        <DeviceTypeIcon kind={deviceKindFor(node, isBt)} size={17} />
      </div>

      <div className="min-w-0 flex-1">
        <b className="block truncate text-[13px] font-bold leading-[1.25] text-ink">
          {node.displayName ?? node.nodeId.slice(0, 8)}
        </b>
        <span
          className={cn(
            "block truncate text-[11.5px] leading-[1.3] text-muted",
            isBt && "text-info",
            latency?.skewWarning && "text-warn",
          )}
        >
          {roleLabel(node, isBt)}
          {latency && (
            <>
              {" · "}
              <span className="font-mono">
                {isBt ? "+" : ""}
                {Math.round(latencyMs)} ms
              </span>
            </>
          )}
        </span>
      </div>

      <Meter level={level} />

      <div className="flex gap-1">
        <MuteSoloButton letter="M" label="Mute" />
        <MuteSoloButton letter="S" label="Solo" />
      </div>

      {canToggleRole && (
        <button
          type="button"
          className="hidden rounded-pill px-2 py-0.5 text-[11px] font-bold text-muted hover:text-ink group-hover:block group-focus-within:block"
          onClick={() => onSetRole(node.role === "controller" ? "node" : "controller")}
        >
          {node.role === "controller" ? "Demote" : "Co-control"}
        </button>
      )}
    </li>
  );
}
