import type { ReactNode } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { cn } from "@/lib/utils";

/**
 * Pill-style option picker built on beUI Tabs. Used for Intensity, Speed and
 * the room mode switch. Controlled; `T` is the union of option values.
 */
export function SegmentedTabs<T extends string>({
  value,
  options,
  onChange,
  disabled = false,
  fullWidth = false,
  icons,
  label,
  className,
}: {
  value: T;
  options: ReadonlyArray<{
    value: T;
    label: string;
    icon?: ReactNode;
    disabled?: boolean;
  }>;
  onChange: (value: T) => void;
  disabled?: boolean;
  fullWidth?: boolean;
  /** With "selected", an option's icon opens only on the active tab. */
  icons?: "always" | "selected";
  label: string;
  className?: string;
}) {
  return (
    <Tabs<T>
      value={value}
      onValueChange={onChange}
      variant="pill"
      icons={icons}
      className={className}
    >
      <TabsList
        aria-label={label}
        wrapperClassName={fullWidth ? "w-full" : undefined}
        className={cn("bg-elevated", fullWidth && "flex w-full")}
      >
        {options.map((opt) => (
          <TabsTrigger
            key={opt.value}
            value={opt.value}
            icon={opt.icon}
            disabled={disabled || opt.disabled}
            wrapperClassName={fullWidth ? "min-w-0 flex-1" : undefined}
            className={cn(
              "px-3.5 py-1.5 text-[13px] font-bold capitalize disabled:opacity-50",
              fullWidth && "w-full",
            )}
          >
            {opt.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
