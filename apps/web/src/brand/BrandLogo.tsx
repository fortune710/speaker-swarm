import { clsx } from "clsx";

/**
 * Isolated brand mark for Swarm. Renders `public/favicon.svg` so the sidebar
 * logo and the browser tab icon always come from the same file.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <img
      src="/favicon.svg"
      alt=""
      aria-hidden
      draggable={false}
      className={className}
    />
  );
}

export function BrandLogo({
  size = "md",
  showWordmark = true,
  shortName = false,
  className,
}: {
  size?: "sm" | "md" | "lg" | "hero";
  showWordmark?: boolean;
  /** Wordmark reads "Swarm" instead of "Swarm Speaker". */
  shortName?: boolean;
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
      <LogoMark className={clsx(markClass, "shrink-0")} />
      {showWordmark && (
        <span
          className={clsx(
            "font-bold tracking-tight text-ink",
            wordClass,
          )}
        >
          Swarm{!shortName && <span className="text-accent"> Speaker</span>}
        </span>
      )}
    </div>
  );
}
