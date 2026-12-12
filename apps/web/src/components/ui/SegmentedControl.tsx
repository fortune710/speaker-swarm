import { clsx } from "clsx";

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  className,
  size = "md",
  disabled = false,
  label = "Mode",
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  className?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  label?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={clsx(
        "inline-flex rounded-pill bg-elevated p-1",
        disabled && "opacity-60",
        className,
      )}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            className={clsx(
              "rounded-pill font-semibold transition",
              size === "sm" ? "px-3 py-1 text-xs" : "px-4 py-1.5 text-sm",
              selected
                ? "bg-hover text-ink shadow-card"
                : "text-muted hover:text-ink",
            )}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
