import { GlassContainer, GlassView, isGlassEffectAPIAvailable } from "expo-glass-effect";
import type { Tabs } from "expo-router";
import { SymbolView, type SFSymbol } from "expo-symbols";
import type { ComponentProps } from "react";
import { Platform, Pressable, Text, View } from "react-native";

type TabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

const ICONS: Record<string, SFSymbol> = {
  index: "qrcode.viewfinder",
  host: "dot.radiowaves.left.and.right",
  room: "square.grid.3x3.fill",
  settings: "gearshape.fill",
};

const ACTIVE = "#1ed760";
const INACTIVE = "#b3b3b3";

/**
 * Floating pill tab bar. Real Liquid Glass on iOS 26+ (expo-glass-effect);
 * a translucent solid fallback elsewhere (Android, older iOS).
 */
export function GlassTabBar({ state, descriptors, emitter, navigateToTab, insets }: TabBarProps) {
  const glass = Platform.OS === "ios" && isGlassEffectAPIAvailable();

  const items = state.routes.map((route, index) => {
    const { options } = descriptors[route.key]!;
    const label = typeof options.title === "string" ? options.title : route.name;
    const focused = state.index === index;
    const color = focused ? ACTIVE : INACTIVE;

    const onPress = () => {
      const event = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
      if (!focused && !event.defaultPrevented) navigateToTab(route.key);
    };

    return (
      <Pressable
        key={route.key}
        accessibilityRole="tab"
        accessibilityState={{ selected: focused }}
        accessibilityLabel={label}
        onPress={onPress}
        onLongPress={() => emitter.emit({ type: "tabLongPress", target: route.key })}
        className="items-center gap-1 px-4 py-2"
      >
        {Platform.OS === "ios" ? (
          <SymbolView name={ICONS[route.name] ?? "circle"} tintColor={color} size={22} />
        ) : (
          <View style={{ height: 22, width: 22, borderRadius: 11, backgroundColor: color, opacity: 0.9 }} />
        )}
        <Text style={{ color, fontSize: 11, fontWeight: "600" }}>{label}</Text>
      </Pressable>
    );
  });

  return (
    <View
      pointerEvents="box-none"
      style={{ position: "absolute", left: 0, right: 0, bottom: Math.max(insets.bottom, 12), alignItems: "center" }}
    >
      {glass ? (
        <GlassContainer spacing={8}>
          <GlassView glassEffectStyle="regular" isInteractive colorScheme="dark" style={{ borderRadius: 32 }}>
            <View className="flex-row items-center px-2 py-1">{items}</View>
          </GlassView>
        </GlassContainer>
      ) : (
        <View
          className="flex-row items-center rounded-full border border-card bg-elevated/90 px-2 py-1"
          style={{ elevation: 8 }}
        >
          {items}
        </View>
      )}
    </View>
  );
}
