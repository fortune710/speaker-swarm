import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "outline"
  | "light"
  | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-accent text-on-accent hover:scale-[1.03] hover:bg-accent-hover",
  secondary: "bg-elevated text-ink hover:bg-[#2a2a2a]",
  ghost: "bg-transparent text-muted hover:bg-hover hover:text-ink",
  outline:
    "bg-transparent text-ink shadow-[inset_0_0_0_1px_var(--color-border-light)] hover:shadow-[inset_0_0_0_1px_#fff]",
  light: "bg-[#eee] text-[#181818] hover:bg-white",
  danger: "bg-elevated text-danger hover:bg-hover",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "px-3 py-1.5 text-xs",
  md: "px-4 py-2 text-sm",
  lg: "px-5 py-2.5 text-sm",
};

/** Spotify-style pill button. `uppercase` gives the wide-tracked label look. */
export function Button({
  variant = "secondary",
  size = "md",
  uppercase = false,
  active,
  icon,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  uppercase?: boolean;
  /** Renders aria-pressed and an accent ring for toggle-style buttons. */
  active?: boolean;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={props["aria-pressed"] ?? active}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-pill font-bold transition duration-150",
        "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100",
        SIZES[size],
        VARIANTS[variant],
        uppercase && "text-xs uppercase tracking-[1.4px]",
        active && "text-accent ring-2 ring-accent",
        className,
      )}
      {...props}
    >
      {icon}
      {children}
    </button>
  );
}
