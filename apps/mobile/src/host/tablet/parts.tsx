import { type PropsWithChildren, type ReactNode, useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import type { PillTone } from "../hostSummary";

/** Web `PanelCard`: #181818 fill, soft outline, bold title with an optional action. */
export function Panel({ title, action, children }: PropsWithChildren<{ title?: ReactNode; action?: ReactNode }>) {
  return (
    <View className="gap-3 rounded-lg border border-border-strong bg-[#181818] p-4">
      {title || action ? (
        <View className="flex-row items-center justify-between">
          {typeof title === "string" ? <Text className="text-base font-bold text-foreground">{title}</Text> : title}
          {action}
        </View>
      ) : null}
      {children}
    </View>
  );
}

const PILL_TEXT: Record<PillTone, string> = { neutral: "text-[#cbcbcb]", warn: "text-warning", ok: "text-primary" };

/** Web `StatusPill`: translucent black capsule; `dot` adds the live indicator. */
export function Pill({ children, tone = "neutral", mono, dot }: { children: string; tone?: PillTone; mono?: boolean; dot?: boolean }) {
  return (
    <View className="flex-row items-center gap-1.5 rounded-full bg-black/35 px-2.5 py-1">
      {dot ? <View className="h-2 w-2 rounded-full bg-primary" /> : null}
      <Text className={`text-xs font-semibold ${PILL_TEXT[tone]} ${mono ? "font-mono" : ""}`}>{children}</Text>
    </View>
  );
}

/** Web `SegmentedTabs`: pill track, selected option raised. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} className={`flex-row rounded-full bg-[#1f1f1f] p-1 ${disabled ? "opacity-40" : ""}`}>
      {options.map((o) => {
        const on = o === value;
        return (
          <Pressable
            key={o}
            accessibilityRole="tab"
            accessibilityState={{ selected: on, disabled }}
            disabled={disabled}
            onPress={() => onChange(o)}
            className={`flex-1 items-center rounded-full py-1.5 ${on ? "bg-[#3a3a3a]" : ""}`}
          >
            <Text className={`text-[13px] font-bold capitalize ${on ? "text-foreground" : "text-muted"}`}>{o}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function FieldLabel({ children, trailing }: { children: string; trailing?: ReactNode }) {
  return (
    <View className="mb-1.5 mt-3.5 flex-row items-center justify-between">
      <Text className="text-xs font-bold text-muted">{children}</Text>
      {trailing}
    </View>
  );
}

export function PanelSwitch({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return <Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{ true: "#1ed760", false: "#3a3a3a" }} />;
}

/** The main stage background: `#1b2a20` fading into the surface by 210 px, as on the web. */
export function StageGradient() {
  const [size, setSize] = useState({ width: 0, height: 0 });
  return (
    <View pointerEvents="none" className="absolute inset-0" onLayout={(e) => setSize(e.nativeEvent.layout)}>
      {size.width > 0 ? (
        <Svg width={size.width} height={size.height}>
          <Defs>
            <LinearGradient id="stage" x1="0" y1="0" x2="0" y2="210" gradientUnits="userSpaceOnUse">
              <Stop offset="0" stopColor="#1b2a20" />
              <Stop offset="1" stopColor="#121212" />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width={size.width} height={size.height} fill="url(#stage)" />
        </Svg>
      ) : null}
    </View>
  );
}
