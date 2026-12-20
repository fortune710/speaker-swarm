import type { ReactNode } from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { PresenceNode } from "@swarm/core/protocol";
import type { CalibUiState } from "@/calibration/MobileCalibrationSession";
import { Button } from "@/components/ui";
import { inspectorWidth } from "@/layout/breakpoints";
import { tabBarClearance } from "@/layout/chrome";
import { HAS_SIDEBAR } from "@/layout/device";
import type { SurroundSettings } from "../HostSession";
import { calibrationPill, speakersPill, syncPill, type TransportSummary } from "../hostSummary";
import { INITIAL_SURROUND, SpeakersPanel, SurroundPanel, type SurroundUi } from "./panels";
import { Panel, Pill, StageGradient } from "./parts";
import { TransportBar } from "./TransportBar";

export interface TabletHostProps {
  code: string;
  inviteLink: string | null;
  nodes: PresenceNode[];
  selfId?: string;
  skewMs: number | null;
  calibration: CalibUiState;
  summary: TransportSummary;
  live: boolean;
  delayMs: number;
  surround: SurroundUi;
  onSurround: (patch: SurroundSettings) => void;
  onCalibrate: () => void;
  /** Playing file position in ms (0 for live audio). */
  positionMs: number;
  onPlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onDelay: (deltaMs: number) => void;
  onLeave: () => void;
  /** The source buttons and their status lines (shared with the phone layout). */
  sources: ReactNode;
  /** The "now playing on this device" card, when there is one. */
  nowPlaying: ReactNode;
}

function hostOf(link: string | null): string {
  if (!link) return "";
  try {
    return new URL(link).host;
  } catch {
    return "";
  }
}

/**
 * The iPad host workspace: the web layout without its left sidebar. A main stage on the left,
 * the surround / speakers column on the right (the invite card lives in the sidebar on iPad), and the transport bar along the bottom
 * above the floating tab bar (or beside the sidebar on iPad).
 */
export function TabletHost(p: TabletHostProps) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const bottom = Math.max(16, tabBarClearance(!HAS_SIDEBAR, insets.bottom));
  const calib = calibrationPill(p.calibration);

  return (
    <View className="flex-1 bg-black">
      <View className={`min-h-0 flex-1 flex-row gap-2 ${HAS_SIDEBAR ? "pr-2" : "px-2"}`} style={{ paddingTop: insets.top + 8 }}>
        <View className="flex-1 overflow-hidden rounded-lg bg-background">
          <StageGradient />
          <ScrollView contentContainerStyle={{ padding: 24, gap: 16 }}>
            <View className="flex-row items-end justify-between gap-4">
              <View className="flex-1 gap-0.5">
                <Text numberOfLines={1} className="text-xs font-bold text-[#cbcbcb]">
                  {`Room · ${hostOf(p.inviteLink)}`}
                </Text>
                <Text numberOfLines={1} className="mb-2 text-[34px] font-extrabold leading-[38px] tracking-[-0.8px] text-foreground">
                  {`Room ${p.code}`}
                </Text>
                <View className="flex-row flex-wrap items-center gap-2">
                  <Pill dot>{speakersPill(p.nodes.length)}</Pill>
                  <Pill mono>{syncPill(p.skewMs)}</Pill>
                  <Pill tone={calib.tone}>{calib.label}</Pill>
                </View>
              </View>
              <Button onPress={p.onCalibrate} disabled={p.nodes.length === 0}>
                Calibrate
              </Button>
            </View>

            <Panel title="Sources">{p.sources}</Panel>
            {p.nowPlaying}
            <Button variant="outline" onPress={p.onLeave} className="self-start">
              End room
            </Button>
          </ScrollView>
        </View>

        <View style={{ width: inspectorWidth(width), flexShrink: 0 }}>
          <ScrollView contentContainerStyle={{ gap: 8 }}>
            <SurroundPanel value={p.surround} onChange={p.onSurround} />
            <SpeakersPanel nodes={p.nodes} selfId={p.selfId} />
          </ScrollView>
        </View>
      </View>

      {/* In flow, so the columns end above it; the floating tab bar sits in the space below. */}
      <View className={`pt-2 ${HAS_SIDEBAR ? "pr-2" : "px-2"}`} style={{ marginBottom: bottom - 8 }}>
        <TransportBar
          summary={p.summary}
          live={p.live}
          delayMs={p.delayMs}
          skewMs={p.skewMs}
          positionMs={p.positionMs}
          onPlayPause={p.onPlayPause}
          onPrev={p.onPrev}
          onNext={p.onNext}
          onDelay={p.onDelay}
        />
      </View>
    </View>
  );
}

export { INITIAL_SURROUND };
