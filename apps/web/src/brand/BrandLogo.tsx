import { clsx } from "clsx";

/**
 * Isolated brand mark for Swarm Speaker.
 *
 * Owner: swap the SVG paths in `LogoMark` (and `public/favicon.svg`) for
 * final custom artwork. Keep this component as the single import site so
 * the rest of the UI stays untouched.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <rect width="64" height="64" rx="14" fill="#121212" />
      <circle cx="32" cy="32" r="18" stroke="#1ED760" strokeWidth="3" />
      <circle cx="32" cy="32" r="6" fill="#1ED760" />
      <path
        d="M20 22c6-4 18-4 24 0M18 32c7-5 21-5 28 0M20 42c6 4 18 4 24 0"
        stroke="#1ED760"
        strokeWidth="2.5"
        strokeLinecap="round"
        opacity="0.85"
      />
    </svg>
  );
}

export function BrandLogo({
  size = "md",
  showWordmark = true,
  className,
}: {
  size?: "sm" | "md" | "lg" | "hero";
  showWordmark?: boolean;
  className?: string;
}) {
  const markClass = {
    sm: "h-7 w-7",
    md: "h-9 w-9",
    lg: "h-12 w-12",
    hero: "h-16 w-16",
  }[size];

  const wordClass = {
    sm: "text-base",
    md: "text-lg",
    lg: "text-2xl",
    hero: "text-4xl sm:text-5xl",
  }[size];

  return (
    <div className={clsx("flex items-center gap-3", className)}>
      <LogoMark className={clsx(markClass, "shrink-0 rounded-lg")} />
      {showWordmark && (
        <span
          className={clsx(
            "font-bold tracking-tight text-ink",
            wordClass,
          )}
        >
          Swarm <span className="text-accent">Speaker</span>
        </span>
      )}
    </div>
  );
}
