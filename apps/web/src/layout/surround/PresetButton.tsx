import type { ComponentType } from "react";
import type { IconProps } from "@/components/icons";
import { cn } from "@/lib/utils";

export function PresetButton({
  title,
  blurb,
  Icon,
  active,
  disabled,
  soon,
  onClick,
}: {
  title: string;
  blurb: string;
  Icon: ComponentType<IconProps>;
  active?: boolean;
  disabled?: boolean;
  /** Not implemented yet: inert, with a "Soon" tag. */
  soon?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled || soon}
      onClick={onClick}
      className={cn(
        "relative flex flex-col gap-1 rounded-[6px] bg-elevated px-2.5 py-[9px] text-left transition",
        "hover:enabled:bg-[#2a2a2a] disabled:cursor-not-allowed",
        soon ? "opacity-50" : disabled && "opacity-50",
        active && "shadow-[inset_0_0_0_1.5px_var(--color-accent)]",
      )}
    >
      <Icon size={20} className={active ? "text-accent" : "text-muted"} />
      <b className="text-[13px] font-bold text-ink">{title}</b>
      <span className="text-[11px] leading-[1.3] text-muted">{blurb}</span>
      {soon && (
        <span className="absolute right-2 top-2 rounded-pill bg-card px-1.5 py-px text-[9.5px] font-semibold text-near-white">
          Soon
        </span>
      )}
    </button>
  );
}
