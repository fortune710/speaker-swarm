import { SymbolView } from "expo-symbols";
import { Text, View } from "react-native";

import { roomCardSummary } from "@/layout/chrome";

/** Web `RoomLibrary`: the room this device is in, plus a placeholder for saved rooms. */
export function RoomLibrary({ room }: { room: { title: string; speakers: number } | null }) {
  return (
    <View accessibilityLabel="Your rooms">
      <Text className="px-3 pb-2 pt-4 text-sm font-bold text-muted">Your rooms</Text>
      {room ? (
        <View className="flex-row items-center gap-3 rounded-md bg-[#1f1f1f] p-2">
          <View className="h-11 w-11 items-center justify-center rounded-md bg-[#1b2a20]">
            <SymbolView name="dot.radiowaves.left.and.right" size={20} tintColor="#1ed760" />
          </View>
          <View className="flex-1">
            <Text numberOfLines={1} className="text-sm font-bold text-primary">
              {room.title}
            </Text>
            <Text className="text-xs text-muted">{roomCardSummary(room.speakers)}</Text>
          </View>
        </View>
      ) : null}
      <View className="mt-1 flex-row items-center justify-between rounded-md p-2 opacity-60">
        <Text className="px-1 text-xs text-muted">Saved rooms</Text>
        <View className="rounded-full bg-black/35 px-2.5 py-1">
          <Text className="text-xs font-semibold text-[#cbcbcb]">Soon</Text>
        </View>
      </View>
    </View>
  );
}
