import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Small rounded tag (mockup `.tag`). `dot` adds the green live indicator. */
export function StatusPill({
  children,
  tone = "neutral",
  mono = false,
  dot = false,
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "ok" | "warn" | "danger" | "info";
  mono?: boolean;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill px-2.5 py-1 text-xs font-semibold",
        mono && "font-mono tracking-tight",
        tone === "neutral" && "bg-black/35 text-near-white",
        tone === "ok" && "bg-black/35 text-accent",
        tone === "warn" && "bg-black/35 text-warn",
        tone === "danger" && "bg-black/35 text-danger",
        tone === "info" && "bg-black/35 text-info",
        className,
      )}
    >
      {dot && (
        <span className="h-2 w-2 flex-none rounded-full bg-accent shadow-[0_0_0_3px_rgba(30,215,96,0.2)]" />
      )}
      {children}
    </span>
  );
}
