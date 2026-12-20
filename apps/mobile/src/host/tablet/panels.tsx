import { SymbolView } from "expo-symbols";
import { Pressable, Share, Text, View } from "react-native";
import QRCode from "react-native-qrcode-svg";

import type { PresenceNode } from "@swarm/core/protocol";
import { INTENSITY_PARAMS } from "@swarm/core/surround";
import { Button } from "@/components/ui";
import type { SurroundSettings } from "../HostSession";
import { FieldLabel, Panel, PanelSwitch, Segmented } from "./parts";

const PRESETS = [
  { id: "gentle_drift", title: "Gentle Drift", blurb: "Slow L↔R drift", icon: "waveform.path" },
  { id: "room_orbit", title: "Room Orbit", blurb: "Circles the room", icon: "arrow.triangle.2.circlepath" },
  { id: "energy_reactive", title: "Energy-Reactive", blurb: "Widens on beats", icon: "bolt.fill" },
  { id: "zone_split", title: "Smart Zone Split", blurb: "Bass on big speakers", icon: "square.split.2x1" },
  { id: "noop", title: "Static Hold", blurb: "No motion", icon: "pause.fill" },
] as const;

const INTENSITIES = ["subtle", "balanced", "dramatic"] as const;
const SPEEDS = ["slow", "medium", "dynamic"] as const;

export type SurroundUi = Required<SurroundSettings>;
export const INITIAL_SURROUND: SurroundUi = { enabled: false, presetId: "gentle_drift", intensity: "balanced", speed: "medium" };

export function SurroundPanel({ value, onChange }: { value: SurroundUi; onChange: (patch: SurroundSettings) => void }) {
  const off = !value.enabled;
  return (
    <Panel
      title="Automatic Surround"
      action={<PanelSwitch label="Automatic surround" value={value.enabled} onChange={(enabled) => onChange({ enabled })} />}
    >
      <Text className="text-xs leading-[17px] text-muted">
        Set-and-forget fluctuation across your speakers. Equal-power crossfades keep the room full.
      </Text>
      <View className={off ? "opacity-40" : undefined}>
        <View className="flex-row flex-wrap gap-2">
          {PRESETS.map((p) => {
            const on = value.presetId === p.id;
            return (
              <Pressable
                key={p.id}
                accessibilityRole="button"
                accessibilityState={{ selected: on, disabled: off }}
                disabled={off}
                onPress={() => onChange({ presetId: p.id, enabled: true })}
                className={`w-[48.5%] gap-1 rounded-md bg-[#1f1f1f] px-2.5 py-2.5 ${on ? "border-[1.5px] border-primary" : "border-[1.5px] border-transparent"}`}
              >
                <SymbolView name={p.icon} size={20} tintColor={on ? "#1ed760" : "#b3b3b3"} />
                <Text className="text-[13px] font-bold text-foreground">{p.title}</Text>
                <Text className="text-[11px] leading-[14px] text-muted">{p.blurb}</Text>
              </Pressable>
            );
          })}
        </View>

        <FieldLabel trailing={<Text className="font-mono text-xs text-primary">{`Floor guard ≥${(INTENSITY_PARAMS[value.intensity].floor * 100).toFixed(0)}%`}</Text>}>Intensity</FieldLabel>
        <Segmented label="Intensity" value={value.intensity} options={INTENSITIES} disabled={off} onChange={(intensity) => onChange({ intensity })} />
        <FieldLabel>Speed</FieldLabel>
        <Segmented label="Speed" value={value.speed} options={SPEEDS} disabled={off} onChange={(speed) => onChange({ speed })} />
      </View>
    </Panel>
  );
}

/** Web `InviteCard` (moved here from the left sidebar): room code, device count, QR and share. */
export function InvitePanel({ code, link, count }: { code: string; link: string | null; count: number }) {
  return (
    <View accessibilityLabel="Invite" className="rounded-lg border border-border-strong bg-[#181818] p-4">
      <View className="flex-row items-center justify-between gap-3">
        <View className="flex-1 gap-1">
          <Text className="text-xs font-bold uppercase tracking-[1.4px] text-muted">Room code</Text>
          <Text accessibilityLabel="room code" className="font-mono text-[34px] font-bold leading-[38px] tracking-[6px] text-foreground">
            {code}
          </Text>
          <Text className="text-xs text-muted">
            <Text className="font-mono font-bold text-foreground">{count}</Text>
            {` device${count === 1 ? "" : "s"} connected`}
          </Text>
        </View>
        {link ? (
          <View className="rounded-md bg-white p-1.5">
            <QRCode value={link} size={96} />
          </View>
        ) : null}
      </View>
      <Button
        variant="secondary"
        size="sm"
        className="mt-2.5 self-stretch"
        disabled={!link}
        onPress={() => link && void Share.share({ message: `Join my Swarm room ${code}: ${link}` })}
      >
        Share invite
      </Button>
    </View>
  );
}

const ROLE_LABEL: Record<string, string> = { host: "Host", controller: "Controller", node: "Speaker" };

export function SpeakersPanel({ nodes, selfId }: { nodes: PresenceNode[]; selfId?: string }) {
  return (
    <Panel
      title={
        <Text className="text-base font-bold text-foreground">
          Speakers <Text className="font-normal text-muted">{`· ${nodes.length}`}</Text>
        </Text>
      }
    >
      {nodes.length === 0 ? (
        <View className="rounded-md bg-[#1f1f1f] p-4">
          <Text className="text-sm text-muted">Waiting for devices to join…</Text>
        </View>
      ) : (
        nodes.map((n) => (
          <View key={n.nodeId} className="flex-row items-center gap-3 rounded-md px-1 py-1.5">
            <View className={`h-2.5 w-2.5 rounded-full ${n.connected ? "bg-primary" : "bg-[#6a6a6a]"}`} />
            <View className="flex-1">
              <Text numberOfLines={1} className="text-sm font-bold text-foreground">
                {n.displayName ?? n.nodeId.slice(0, 8)}
                {n.nodeId === selfId ? " (you)" : ""}
              </Text>
              <Text className="text-xs text-muted">{`${ROLE_LABEL[n.role] ?? n.role}${n.connected ? "" : " · offline"}`}</Text>
            </View>
          </View>
        ))
      )}
    </Panel>
  );
}
