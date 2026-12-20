import { useRouter, useSegments } from "expo-router";
import { Image, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { InvitePanel } from "@/host/tablet/panels";
import { activeNavName, sidebarWidth } from "@/layout/chrome";
import { useRoomContext } from "@/room/RoomProvider";
import appIcon from "../../../assets/images/icon.png";
import { NavList } from "./NavList";

/** Web `Sidebar`: brand, the four screens, and (while hosting) the invite card at the bottom. */
export function Sidebar() {
  const router = useRouter();
  const segments = useSegments();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { state, host, inviteLink } = useRoomContext();
  const session = state.session;
  const invite = host && state.status === "joined" && session?.role === "host" ? { code: session.code, link: inviteLink } : null;

  return (
    <View
      accessibilityRole="menu"
      className="gap-2"
      style={{ width: sidebarWidth(width), marginTop: insets.top + 8, marginLeft: 8, marginRight: 8, marginBottom: 8 }}
    >
      <View className="flex-1 rounded-lg bg-[#181818] px-1 py-3">
        <View className="flex-row items-center gap-2.5 px-3 pb-3">
          <Image source={appIcon} accessibilityIgnoresInvertColors style={{ width: 28, height: 28, borderRadius: 7 }} />
          <Text className="text-lg font-extrabold tracking-[-0.3px] text-foreground">Swarm</Text>
        </View>
        <NavList active={activeNavName(segments)} onNav={(item) => router.navigate(item.href)} />
      </View>
      {invite ? <InvitePanel code={invite.code} link={invite.link} count={state.nodes.length} /> : null}
    </View>
  );
}
