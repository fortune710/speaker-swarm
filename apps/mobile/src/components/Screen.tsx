import type { PropsWithChildren } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** Extra bottom padding so content clears the floating glass tab bar. */
export const TAB_BAR_CLEARANCE = 112;

type ScreenProps = PropsWithChildren<{ title: string; subtitle?: string }>;

export function Screen({ title, subtitle, children }: ScreenProps) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      className="flex-1 bg-surface"
      contentContainerStyle={{
        paddingTop: insets.top + 16,
        paddingHorizontal: 20,
        paddingBottom: TAB_BAR_CLEARANCE + insets.bottom,
        gap: 16,
      }}
    >
      <View className="gap-1">
        <Text className="text-3xl font-bold text-ink">{title}</Text>
        {subtitle ? <Text className="text-base text-muted">{subtitle}</Text> : null}
      </View>
      {children}
    </ScrollView>
  );
}

export function Card({ children }: PropsWithChildren) {
  return <View className="gap-3 rounded-2xl bg-card p-4">{children}</View>;
}

export function CardTitle({ children }: PropsWithChildren) {
  return <Text className="text-sm font-semibold uppercase tracking-widest text-muted">{children}</Text>;
}

export function Body({ children }: PropsWithChildren) {
  return <Text className="text-base text-ink">{children}</Text>;
}
