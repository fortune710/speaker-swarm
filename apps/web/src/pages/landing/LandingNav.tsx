import { useEffect, useState } from "react";
import { BrandLogo } from "../../brand/BrandLogo";
import { cn } from "@/lib/utils";
import { DownloadButton } from "./DownloadButton";
import { WebButton } from "./WebButton";

const LINKS = [
  { href: "#features", label: "Features" },
  { href: "#how", label: "How it works" },
  { href: "#faq", label: "FAQ" },
];

/** True once the page has scrolled and content slides under the bar. */
function useScrolled(threshold = 8) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > threshold);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [threshold]);
  return scrolled;
}

export function LandingNav() {
  const scrolled = useScrolled();
  return (
    <header
      className={cn(
        "sticky top-0 z-40 border-b backdrop-blur-md transition-colors duration-300",
        scrolled ? "border-border/50 bg-canvas/80" : "border-transparent bg-transparent",
      )}
    >
      <nav className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <a href="/" className="no-underline" aria-label="Swarm home">
          <BrandLogo size="md" shortName />
        </a>
        <ul className="m-0 ml-4 hidden list-none gap-6 p-0 md:flex">
          {LINKS.map((l) => (
            <li key={l.href}>
              <a href={l.href} className="text-sm text-muted no-underline transition hover:text-ink">
                {l.label}
              </a>
            </li>
          ))}
        </ul>
        <div className="ml-auto flex items-center gap-2">
          <span className="hidden sm:inline-flex">
            <DownloadButton size="sm" />
          </span>
          <WebButton size="sm" />
        </div>
      </nav>
    </header>
  );
}
