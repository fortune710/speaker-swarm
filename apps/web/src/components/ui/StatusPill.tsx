import { clsx } from "clsx";
import type { ReactNode } from "react";

export function StatusPill({
  children,
  tone = "neutral",
  mono = false,
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "ok" | "warn" | "danger" | "info";
  mono?: boolean;
  className?: string;
}) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1.5 rounded-pill px-2.5 py-1 text-xs font-semibold",
        mono && "font-mono tracking-tight",
        tone === "neutral" && "bg-elevated text-muted",
        tone === "ok" && "bg-[rgba(30,215,96,0.12)] text-accent",
        tone === "warn" && "bg-[rgba(255,164,43,0.12)] text-warn",
        tone === "danger" && "bg-[rgba(243,114,127,0.12)] text-danger",
        tone === "info" && "bg-[rgba(83,157,245,0.12)] text-info",
        className,
      )}
    >
      {children}
    </span>
  );
}
