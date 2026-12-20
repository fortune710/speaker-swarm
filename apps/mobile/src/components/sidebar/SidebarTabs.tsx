import { TabList, TabSlot, TabTrigger, Tabs } from "expo-router/ui";
import { View } from "react-native";

import { NAV_ITEMS } from "@/layout/chrome";
import { Sidebar } from "./Sidebar";

/**
 * iPad navigator: the web's left sidebar beside the screen, in place of the floating tab bar.
 * The `TabList` only declares the four routes (hidden); the sidebar's own rows do the navigating.
 */
export function SidebarTabs() {
  return (
    <Tabs style={{ flex: 1, flexDirection: "row", backgroundColor: "#000000" }}>
      <Sidebar />
      <View style={{ flex: 1 }}>
        <TabSlot />
      </View>
      <TabList style={{ display: "none" }}>
        {NAV_ITEMS.map((i) => (
          <TabTrigger key={i.name} name={i.name} href={i.href} />
        ))}
      </TabList>
    </Tabs>
  );
}
