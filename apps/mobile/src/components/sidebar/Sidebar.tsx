import { useRouter, useSegments } from "expo-router";
import { Image, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import appIcon from "../../../assets/images/icon.png";
import { activeNavName, sidebarWidth } from "@/layout/chrome";
import { useRoomContext } from "@/room/RoomProvider";
import { NavList } from "./NavList";
import { RoomLibrary } from "./RoomLibrary";

/** Web `Sidebar` without its invite card (that lives in the Host screen's right column). */
export function Sidebar() {
  const router = useRouter();
  const segments = useSegments();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { state } = useRoomContext();
  const room =
    state.status === "joined" && state.session ? { title: `Room ${state.session.code}`, speakers: state.nodes.length } : null;

  return (
    <View
      accessibilityRole="menu"
      className="rounded-lg bg-[#181818] px-1 py-3"
      style={{ width: sidebarWidth(width), marginTop: insets.top + 8, marginLeft: 8, marginRight: 8, marginBottom: 8 }}
    >
      <View className="flex-row items-center gap-2.5 px-3 pb-3">
        <Image source={appIcon} accessibilityIgnoresInvertColors style={{ width: 28, height: 28, borderRadius: 7 }} />
        <Text className="text-lg font-extrabold tracking-[-0.3px] text-foreground">Swarm</Text>
      </View>
      <NavList active={activeNavName(segments)} onNav={(item) => router.navigate(item.href)} />
      <RoomLibrary room={room} />
    </View>
  );
}
