import type { CSSProperties, InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/**
 * Range input with a filled track: white at rest, green on hover, thumb shown
 * on hover (styles live in `.slider` in styles.css).
 */
export function Slider({
  value,
  min = 0,
  max = 100,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "min" | "max"> & {
  value: number;
  min?: number;
  max?: number;
}) {
  const span = max - min;
  const pct = span > 0 ? Math.min(100, Math.max(0, ((value - min) / span) * 100)) : 0;
  return (
    <input
      type="range"
      min={min}
      max={max}
      value={value}
      style={{ "--v": `${pct}%` } as CSSProperties}
      className={cn("slider", className)}
      {...props}
    />
  );
}
