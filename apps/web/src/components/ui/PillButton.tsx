import { clsx } from "clsx";
import type { ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "secondary" | "ghost" | "outline" | "danger";
type Size = "sm" | "md" | "lg";

export function PillButton({
  variant = "secondary",
  size = "md",
  active,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  active?: boolean;
  children: ReactNode;
}) {
  const ariaPressed =
    props["aria-pressed"] !== undefined
      ? props["aria-pressed"]
      : active === undefined
        ? undefined
        : active;

  return (
    <button
      type="button"
      className={clsx(
        "inline-flex items-center justify-center gap-2 rounded-pill font-label transition",
        "disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" && "px-3 py-1.5 text-[11px]",
        size === "md" && "px-4 py-2 text-xs",
        size === "lg" && "px-6 py-3 text-sm",
        variant === "primary" &&
          "bg-accent text-on-accent hover:bg-accent-hover shadow-[0_8px_24px_rgba(30,215,96,0.22)]",
        variant === "secondary" &&
          "bg-elevated text-ink hover:bg-hover",
        variant === "ghost" &&
          "bg-transparent text-muted hover:bg-hover hover:text-ink",
        variant === "outline" &&
          "border border-border-light bg-transparent text-ink hover:border-ink",
        variant === "danger" &&
          "bg-elevated text-danger hover:bg-hover",
        active && "ring-2 ring-accent text-accent",
        className,
      )}
      {...props}
      aria-pressed={ariaPressed}
    >
      {children}
    </button>
  );
}
