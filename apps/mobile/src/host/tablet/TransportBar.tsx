import { SymbolView } from "expo-symbols";
import { Pressable, Text, View } from "react-native";

import type { TransportSummary } from "../hostSummary";

/** Web `TransportBar`: now playing on the left, play/pause in the middle, delay on the right. */
export function TransportBar({
  summary,
  live,
  delayMs,
  onPlayPause,
  onDelay,
}: {
  summary: TransportSummary;
  live: boolean;
  delayMs: number;
  onPlayPause: () => void;
  onDelay: (deltaMs: number) => void;
}) {
  return (
    <View className="flex-row items-center gap-4 rounded-lg border border-border-strong bg-black px-4 py-2.5">
      <View className="flex-1 flex-row items-center gap-3.5">
        <View className="h-14 w-14 items-center justify-center rounded-md bg-[#1b2a20]">
          <SymbolView name="music.note" size={24} tintColor="#1ed760" />
        </View>
        <View className="flex-1">
          <Text numberOfLines={1} className="text-sm font-bold text-foreground">
            {summary.title}
          </Text>
          <Text numberOfLines={1} className="text-xs text-muted">
            {summary.subtitle}
          </Text>
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={summary.playing ? "Pause" : "Play"}
        accessibilityState={{ disabled: !summary.canPlayPause }}
        disabled={!summary.canPlayPause}
        onPress={onPlayPause}
        className={`h-11 w-11 items-center justify-center rounded-full bg-white ${summary.canPlayPause ? "" : "opacity-40"}`}
      >
        <SymbolView name={summary.playing ? "pause.fill" : "play.fill"} size={18} tintColor="#000000" />
      </Pressable>

      <View className="flex-1 flex-row items-center justify-end gap-2">
        {live ? (
          <>
            <Text className="font-mono text-xs text-muted">{`Delay ${delayMs} ms`}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Less delay" onPress={() => onDelay(-50)} className="h-8 w-8 items-center justify-center rounded-full bg-[#1f1f1f]">
              <SymbolView name="minus" size={14} tintColor="#ffffff" />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="More delay" onPress={() => onDelay(50)} className="h-8 w-8 items-center justify-center rounded-full bg-[#1f1f1f]">
              <SymbolView name="plus" size={14} tintColor="#ffffff" />
            </Pressable>
          </>
        ) : null}
      </View>
    </View>
  );
}
