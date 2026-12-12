import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Circular icon-only button. `label` becomes the accessible name. */
export function IconButton({
  label,
  size = 36,
  tone = "default",
  className,
  children,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & {
  label: string;
  size?: number;
  tone?: "default" | "ghost" | "white" | "accent";
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      style={{ width: size, height: size }}
      className={cn(
        "grid flex-none place-items-center rounded-full transition duration-150",
        "hover:scale-105 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100",
        tone === "default" && "bg-elevated text-ink hover:bg-[#2a2a2a]",
        tone === "ghost" && "bg-transparent text-muted hover:text-ink",
        tone === "white" && "bg-white text-black",
        tone === "accent" && "bg-accent text-on-accent",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
