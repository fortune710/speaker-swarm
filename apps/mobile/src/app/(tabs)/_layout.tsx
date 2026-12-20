import { Tabs } from "expo-router";

import { GlassTabBar } from "@/components/GlassTabBar";
import { SidebarTabs } from "@/components/sidebar/SidebarTabs";
import { HAS_SIDEBAR } from "@/layout/device";

export default function TabsLayout() {
  if (HAS_SIDEBAR) return <SidebarTabs />;
  return (
    <Tabs
      tabBar={(props) => <GlassTabBar {...props} />}
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: "#121212" } }}
    >
      <Tabs.Screen name="index" options={{ title: "Join" }} />
      <Tabs.Screen name="host" options={{ title: "Host" }} />
      <Tabs.Screen name="room" options={{ title: "Room" }} />
      <Tabs.Screen name="settings" options={{ title: "Settings" }} />
    </Tabs>
  );
}
