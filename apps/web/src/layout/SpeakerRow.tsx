import type { PresenceNode } from "@swarm/core";
import { DeviceTypeIcon, type DeviceKind } from "@/components/icons";
import { Meter } from "@/components/ui/Meter";
import { cn } from "@/lib/utils";

/** Output latency at or above this reads as a Bluetooth bridge. */
export const BT_BRIDGE_MS = 80;

/** A host edit to one speaker (sent as `device.set`). */
export interface DevicePatch {
  muted?: boolean;
  solo?: boolean;
  displayName?: string;
  speakerType?: NonNullable<PresenceNode["speakerType"]>;
}

export interface NodeLatency {
  measuredOutputLatencyMs: number;
  delayTrimMs: number;
  skewWarning: boolean;
}

/** Glyph from the speaker type when known, else inferred from role/latency. */
export function deviceKindFor(node: PresenceNode, isBt: boolean): DeviceKind {
  if (isBt || node.speakerType === "bluetooth_speaker") return "speaker";
  if (node.speakerType === "tablet") return "tablet";
  if (node.speakerType === "laptop") return "laptop";
  if (node.speakerType === "phone") return "phone";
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

/** Mute / Solo circle: live for the host, a read-only indicator for everyone else. */
function MuteSoloButton({
  letter,
  label,
  pressed,
  disabled,
  onToggle,
}: {
  letter: "M" | "S";
  label: "Mute" | "Solo";
  pressed: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      title={label}
      onClick={onToggle}
      className={cn(
        "h-[22px] w-[22px] rounded-full text-[10px] font-bold shadow-[inset_0_0_0_1px_var(--color-border)] transition-colors",
        pressed
          ? letter === "M"
            ? "bg-warn text-black shadow-none"
            : "bg-white text-black shadow-none"
          : "text-muted",
        disabled ? "cursor-default" : "hover:text-ink",
      )}
    >
      {letter}
    </button>
  );
}

const SPEAKER_TYPES: Array<{ value: NonNullable<PresenceNode["speakerType"]>; label: string }> = [
  { value: "phone", label: "Phone" },
  { value: "tablet", label: "Tablet" },
  { value: "laptop", label: "Laptop" },
  { value: "bluetooth_speaker", label: "Bluetooth speaker" },
];

/** Name that the host can edit in place; commits on blur or Enter when it changed. */
function RenameField({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  return (
    <input
      aria-label="Rename speaker"
      defaultValue={name}
      maxLength={40}
      spellCheck={false}
      className="m-0 block w-full truncate rounded-[4px] border-0 bg-transparent p-0 text-[13px] font-bold leading-[1.25] text-ink outline-none focus:bg-elevated focus:px-1"
      onBlur={(e) => {
        const next = e.currentTarget.value.trim();
        if (next && next !== name) onRename(next);
        else e.currentTarget.value = name;
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = name;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/** One speaker line, following the mockup's `.spk` row. */
export function SpeakerRow({
  node,
  latency,
  isBt,
  isHost,
  onSetRole,
  onSetDevice,
  onCalibrate,
}: {
  node: PresenceNode;
  latency?: NodeLatency;
  isBt: boolean;
  isHost: boolean;
  onSetRole: (role: "controller" | "node") => void;
  onSetDevice: (patch: DevicePatch) => void;
  /** Measure just this speaker again. Omit when the room cannot do it yet. */
  onCalibrate?: () => void;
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
        {isHost ? (
          <RenameField
            key={node.displayName}
            name={node.displayName ?? node.nodeId.slice(0, 8)}
            onRename={(displayName) => onSetDevice({ displayName })}
          />
        ) : (
          <b className="block truncate text-[13px] font-bold leading-[1.25] text-ink">
            {node.displayName ?? node.nodeId.slice(0, 8)}
          </b>
        )}
        <span
          className={cn(
            "block truncate text-[11.5px] leading-[1.3] text-muted",
            isBt && "text-info",
            latency?.skewWarning && "text-warn",
          )}
        >
          {roleLabel(node, isBt)}
          {node.muted && " · Muted"}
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
        <MuteSoloButton
          letter="M"
          label="Mute"
          pressed={node.muted ?? false}
          disabled={!isHost}
          onToggle={() => onSetDevice({ muted: !node.muted })}
        />
        <MuteSoloButton
          letter="S"
          label="Solo"
          pressed={node.solo ?? false}
          disabled={!isHost}
          onToggle={() => onSetDevice({ solo: !node.solo })}
        />
      </div>

      {isHost && (
        <select
          aria-label="Speaker type"
          defaultValue={node.speakerType ?? "phone"}
          key={node.speakerType}
          className="hidden max-w-[104px] rounded-[6px] bg-elevated px-1.5 py-0.5 text-[11px] font-bold text-muted outline-none hover:text-ink focus:text-ink group-hover:block group-focus-within:block"
          onChange={(e) =>
            onSetDevice({ speakerType: e.currentTarget.value as NonNullable<PresenceNode["speakerType"]> })
          }
        >
          {SPEAKER_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      )}

      {isHost && onCalibrate && !node.nodeId.startsWith("ep:") && (
        <button
          type="button"
          aria-label="Re-calibrate this device"
          title="Measure just this device again"
          className="hidden rounded-pill px-2 py-0.5 text-[11px] font-bold text-muted hover:text-ink group-hover:block group-focus-within:block"
          onClick={onCalibrate}
        >
          Re-calibrate
        </button>
      )}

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
