import { cn } from "@/lib/utils";

export function SkewReadout({ skewMs }: { skewMs: number | null }) {
  const warn = skewMs !== null && Math.abs(skewMs) > 15;
  return (
    <span className={cn("font-mono text-[11px]", warn ? "text-warn" : "text-accent")}>
      skew {skewMs === null ? "—" : `${skewMs >= 0 ? "+" : ""}${skewMs.toFixed(1)} ms`}
    </span>
  );
}
