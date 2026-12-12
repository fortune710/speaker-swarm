import { cn } from "@/lib/utils";

/** Thin level bar. `level` is 0..1. */
export function Meter({
  level,
  className,
}: {
  level: number;
  className?: string;
}) {
  const pct = Math.min(1, Math.max(0, level)) * 100;
  return (
    <div
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      className={cn("h-1 w-[46px] overflow-hidden rounded-pill bg-border", className)}
    >
      <div
        className="h-full rounded-pill bg-accent transition-[width] duration-150"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
