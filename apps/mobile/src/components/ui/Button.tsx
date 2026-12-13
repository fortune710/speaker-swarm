import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, type PressableProps, Text } from "react-native";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export type ButtonProps = Omit<PressableProps, "children" | "className"> & {
  children: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** Stretch to the full width of the parent. */
  fullWidth?: boolean;
  className?: string;
};

const container: Record<ButtonVariant, string> = {
  primary: "bg-accent",
  secondary: "bg-elevated border border-card",
  ghost: "bg-transparent",
  danger: "bg-danger",
};

const label: Record<ButtonVariant, string> = {
  primary: "text-on-accent",
  secondary: "text-ink",
  ghost: "text-ink",
  danger: "text-on-accent",
};

const sizes: Record<ButtonSize, { box: string; text: string }> = {
  sm: { box: "px-4 py-2", text: "text-sm" },
  md: { box: "px-6 py-3", text: "text-base" },
  lg: { box: "px-8 py-4", text: "text-lg" },
};

const spinnerColor: Record<ButtonVariant, string> = {
  primary: "#000000",
  secondary: "#ffffff",
  ghost: "#ffffff",
  danger: "#000000",
};

/** Pill button. Disabled while `loading`. */
export function Button({
  children,
  variant = "primary",
  size = "md",
  loading = false,
  fullWidth = false,
  disabled,
  className = "",
  ...rest
}: ButtonProps) {
  const inactive = Boolean(disabled) || loading;
  const { box, text } = sizes[size];

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      className={[
        "flex-row items-center justify-center gap-2 rounded-full active:opacity-80",
        container[variant],
        box,
        fullWidth ? "self-stretch" : "self-start",
        inactive ? "opacity-50" : "",
        className,
      ].join(" ")}
      {...rest}
    >
      {loading ? <ActivityIndicator size="small" color={spinnerColor[variant]} /> : null}
      <Text className={`font-bold ${text} ${label[variant]}`}>{children}</Text>
    </Pressable>
  );
}
