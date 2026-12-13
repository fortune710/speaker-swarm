import { GlassContainer, GlassView, isGlassEffectAPIAvailable } from "expo-glass-effect";
import type { Tabs } from "expo-router";
import { SymbolView, type SFSymbol } from "expo-symbols";
import { type ComponentProps, useCallback, useEffect, useRef, useState } from "react";
import { type LayoutRectangle, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";

type TabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

const ICONS: Record<string, SFSymbol> = {
  index: "qrcode.viewfinder",
  host: "dot.radiowaves.left.and.right",
  room: "square.grid.3x3.fill",
  settings: "gearshape.fill",
};

const ACTIVE = "#1ed760";
const INACTIVE = "#b3b3b3";
const BAR_RADIUS = 32;
const PILL_RADIUS = 26;
const SPRING = { damping: 18, stiffness: 220, mass: 0.8 } as const;

const AnimatedGlassView = Animated.createAnimatedComponent(GlassView);

/**
 * Floating pill tab bar. On iOS 26+ both the bar and the active-tab highlight are
 * real Liquid Glass (expo-glass-effect) and blend inside one GlassContainer. Elsewhere
 * (Android, older iOS) it falls back to translucent solid surfaces.
 */
export function GlassTabBar({ state, descriptors, emitter, navigateToTab, insets }: TabBarProps) {
  const glass = Platform.OS === "ios" && isGlassEffectAPIAvailable();

  // Active-tab highlight, measured from each item's layout so it slides between tabs.
  // Only transform and opacity animate (GPU-friendly); the pill's size follows the active tab.
  const layouts = useRef<Record<number, LayoutRectangle>>({});
  const placed = useRef(false);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const opacity = useSharedValue(0);
  const [pillSize, setPillSize] = useState({ width: 0, height: 0 });

  const moveTo = useCallback(
    (index: number) => {
      const rect = layouts.current[index];
      if (!rect) return;
      setPillSize((prev) =>
        prev.width === rect.width && prev.height === rect.height
          ? prev
          : { width: rect.width, height: rect.height },
      );
      if (!placed.current) {
        // First placement: snap, don't animate in from the origin.
        x.set(rect.x);
        y.set(rect.y);
        opacity.set(1);
        placed.current = true;
        return;
      }
      x.set(withSpring(rect.x, SPRING));
      y.set(withSpring(rect.y, SPRING));
    },
    [x, y, opacity],
  );

  useEffect(() => {
    moveTo(state.index);
  }, [state.index, moveTo]);

  const pillMotion = useAnimatedStyle(() => ({
    transform: [{ translateX: x.get() }, { translateY: y.get() }],
    opacity: opacity.get(),
  }));
  const pillStyle = [
    { position: "absolute", left: 0, top: 0, width: pillSize.width, height: pillSize.height },
    pillMotion,
  ] as const;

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
        onLayout={(event) => {
          layouts.current[index] = event.nativeEvent.layout;
          if (index === state.index) moveTo(index);
        }}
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
      <View className="flex-row items-center px-2 py-1" style={{ borderRadius: BAR_RADIUS }}>
        {glass ? (
          <GlassContainer spacing={8} pointerEvents="none" style={StyleSheet.absoluteFill}>
            <GlassView
              glassEffectStyle="regular"
              colorScheme="dark"
              style={[StyleSheet.absoluteFill, { borderRadius: BAR_RADIUS }]}
            />
            <AnimatedGlassView
              glassEffectStyle="regular"
              tintColor="rgba(30, 215, 96, 0.28)"
              colorScheme="dark"
              style={[pillStyle, { borderRadius: PILL_RADIUS }]}
            />
          </GlassContainer>
        ) : (
          <>
            <View
              pointerEvents="none"
              className="border border-card bg-elevated/90"
              style={[StyleSheet.absoluteFill, { borderRadius: BAR_RADIUS, elevation: 8 }]}
            />
            <Animated.View
              pointerEvents="none"
              className="bg-hover"
              style={[pillStyle, { borderRadius: PILL_RADIUS }]}
            />
          </>
        )}
        {items}
      </View>
    </View>
  );
}
