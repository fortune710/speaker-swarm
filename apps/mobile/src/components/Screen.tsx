import type { PropsWithChildren } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StageGradient } from "@/host/tablet/parts";
import { tabBarClearance, TAB_BAR_CLEARANCE } from "@/layout/chrome";
import { HAS_SIDEBAR } from "@/layout/device";

export { TAB_BAR_CLEARANCE };

type ScreenProps = PropsWithChildren<{ title: string; subtitle?: string }>;

/** Readable column width for a screen that sits in the iPad stage panel. */
const STAGE_MAX_WIDTH = 760;

export function Screen({ title, subtitle, children }: ScreenProps) {
  const insets = useSafeAreaInsets();
  const heading = (
    <View className="gap-1">
      <Text className="text-3xl font-bold text-ink">{title}</Text>
      {subtitle ? <Text className="text-base text-muted">{subtitle}</Text> : null}
    </View>
  );

  if (HAS_SIDEBAR) {
    // iPad: the screen sits in the same rounded stage panel as the Host workspace, beside the sidebar.
    return (
      <View className="flex-1 overflow-hidden rounded-lg bg-background" style={{ marginTop: insets.top + 8, marginRight: 8, marginBottom: 8 }}>
        <StageGradient />
        <ScrollView contentContainerStyle={{ padding: 24, paddingBottom: 24 + insets.bottom, gap: 16, width: "100%", maxWidth: STAGE_MAX_WIDTH, alignSelf: "center" }}>
          {heading}
          {children}
        </ScrollView>
      </View>
    );
  }

  return (
    <ScrollView
      className="flex-1 bg-background"
      contentContainerStyle={{
        paddingTop: insets.top + 16,
        paddingHorizontal: 20,
        paddingBottom: tabBarClearance(true, insets.bottom),
        gap: 16,
      }}
    >
      {heading}
      {children}
    </ScrollView>
  );
}
