import { SymbolView, type SFSymbol } from "expo-symbols";
import { Pressable, Text, View } from "react-native";

import { formatClock, type TransportSummary } from "../hostSummary";

function IconButton({
  label,
  symbol,
  size = 18,
  onPress,
  disabled,
  tint = "#ffffff",
}: {
  label: string;
  symbol: SFSymbol;
  size?: number;
  onPress?: () => void;
  disabled?: boolean;
  tint?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      className={`h-8 w-8 items-center justify-center rounded-full ${disabled ? "opacity-30" : ""}`}
    >
      <SymbolView name={symbol} size={size} tintColor={tint} />
    </Pressable>
  );
}

/**
 * Web `TransportBar`: now playing on the left; shuffle / previous / play / next / repeat over a
 * progress line in the middle; sync and delay on the right. Shuffle, repeat and seeking are shown
 * but off, because the phone host plays one file or the live phone audio, not a playlist.
 */
export function TransportBar({
  summary,
  live,
  delayMs,
  skewMs,
  positionMs,
  onPlayPause,
  onPrev,
  onNext,
  onDelay,
}: {
  summary: TransportSummary;
  live: boolean;
  delayMs: number;
  skewMs: number | null;
  positionMs: number;
  onPlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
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

      <View className="flex-[1.25] items-center gap-1.5">
        <View className="flex-row items-center gap-3">
          <IconButton label="Shuffle off" symbol="shuffle" disabled />
          <IconButton label="Previous" symbol="backward.end.fill" size={20} disabled={!summary.canPrev} onPress={onPrev} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={summary.playing ? "Pause" : "Play"}
            accessibilityState={{ disabled: !summary.canPlayPause }}
            disabled={!summary.canPlayPause}
            onPress={onPlayPause}
            className={`h-10 w-10 items-center justify-center rounded-full bg-white ${summary.canPlayPause ? "" : "opacity-40"}`}
          >
            <SymbolView name={summary.playing ? "pause.fill" : "play.fill"} size={17} tintColor="#000000" />
          </Pressable>
          <IconButton label="Next" symbol="forward.end.fill" size={20} disabled={!summary.canNext} onPress={onNext} />
          <IconButton label="Repeat off" symbol="repeat" disabled />
        </View>
        <View className="w-full flex-row items-center gap-2">
          <Text className="w-10 text-right font-mono text-[11px] text-muted">{formatClock(positionMs)}</Text>
          <View accessibilityRole="progressbar" accessibilityLabel="Progress" className="h-1 flex-1 rounded-full bg-[#4d4d4d]" />
          <Text className="w-10 font-mono text-[11px] text-muted">--:--</Text>
        </View>
      </View>

      <View className="flex-1 flex-row items-center justify-end gap-2">
        <Text className="font-mono text-xs text-muted">{skewMs === null ? "Sync 0 ms" : `Sync ±${Math.abs(skewMs).toFixed(1)} ms`}</Text>
        {live ? (
          <>
            <Text className="font-mono text-xs text-muted">{`Delay ${delayMs} ms`}</Text>
            <IconButton label="Less delay" symbol="minus" size={14} onPress={() => onDelay(-50)} />
            <IconButton label="More delay" symbol="plus" size={14} onPress={() => onDelay(50)} />
          </>
        ) : null}
      </View>
    </View>
  );
}
