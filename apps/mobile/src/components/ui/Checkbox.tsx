import { Pressable, Text, View } from "react-native";

export type CheckboxProps = {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  disabled?: boolean;
  className?: string;
};

/** Controlled checkbox with an optional label and helper text. */
export function Checkbox({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  className = "",
}: CheckboxProps) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => onCheckedChange(!checked)}
      hitSlop={8}
      className={`flex-row items-start gap-3 active:opacity-80 ${disabled ? "opacity-50" : ""} ${className}`}
    >
      <View
        className={`h-6 w-6 items-center justify-center rounded-md border-2 ${
          checked ? "border-accent bg-accent" : "border-faint bg-transparent"
        }`}
      >
        {checked ? (
          // Check mark: an L-shaped border rotated 45 degrees.
          <View
            className="border-b-2 border-r-2 border-on-accent"
            style={{ width: 6, height: 11, marginTop: -2, transform: [{ rotate: "45deg" }] }}
          />
        ) : null}
      </View>
      {label || description ? (
        <View className="flex-1 gap-0.5">
          {label ? <Text className="text-base text-ink">{label}</Text> : null}
          {description ? <Text className="text-sm text-muted">{description}</Text> : null}
        </View>
      ) : null}
    </Pressable>
  );
}
