import { SymbolView } from "expo-symbols";
import { Pressable, Text, View } from "react-native";

import { NAV_ITEMS, type NavItem } from "@/layout/chrome";

/** Web `NavList`: icon + label rows, the active one raised and bold. */
export function NavList({ active, onNav }: { active: NavItem["name"]; onNav: (item: NavItem) => void }) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel="Workspace">
      {NAV_ITEMS.map((item) => {
        const on = item.name === active;
        return (
          <Pressable
            key={item.name}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={item.label}
            onPress={() => onNav(item)}
            className={`flex-row items-center gap-3.5 rounded-md px-3 py-2.5 ${on ? "bg-[#1f1f1f]" : ""}`}
          >
            <SymbolView name={item.symbol} size={22} tintColor={on ? "#ffffff" : "#b3b3b3"} />
            <Text className={`text-sm ${on ? "font-bold text-foreground" : "text-muted"}`}>{item.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
