import type { PropsWithChildren } from "react";
import { Text, View, type ViewProps } from "react-native";

export type CardVariant = "elevated" | "outline";

export type CardProps = PropsWithChildren<
  Omit<ViewProps, "className"> & { variant?: CardVariant; className?: string }
>;

const variants: Record<CardVariant, string> = {
  elevated: "bg-card",
  outline: "bg-panel border border-card",
};

/** Surface container. Compose with CardHeader / CardTitle / CardDescription / CardContent. */
export function Card({ variant = "elevated", className = "", children, ...rest }: CardProps) {
  return (
    <View className={`gap-3 rounded-2xl p-4 ${variants[variant]} ${className}`} {...rest}>
      {children}
    </View>
  );
}

export function CardHeader({ children }: PropsWithChildren) {
  return <View className="gap-1">{children}</View>;
}

export function CardTitle({ children }: PropsWithChildren) {
  return <Text className="text-sm font-semibold uppercase tracking-widest text-muted">{children}</Text>;
}

export function CardDescription({ children }: PropsWithChildren) {
  return <Text className="text-base text-ink">{children}</Text>;
}

export function CardContent({ children }: PropsWithChildren) {
  return <View className="gap-3">{children}</View>;
}
