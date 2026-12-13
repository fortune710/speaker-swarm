import { BrandLogo } from "../../brand/BrandLogo";
import { DownloadButton } from "./DownloadButton";
import { WebButton } from "./WebButton";

export function Footer() {
  return (
    <>
      <section className="px-4 py-20 text-center sm:px-6">
        <h2 className="m-0 text-3xl font-bold tracking-tight text-ink font-display sm:text-4xl">
          Ready to start the party?
        </h2>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <DownloadButton size="lg" variant="primary" />
          <WebButton size="lg" variant="outline" />
        </div>
      </section>
      <footer className="border-t border-border/40 px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4">
          <BrandLogo size="sm" shortName />
          <p className="m-0 text-xs text-faint">© {new Date().getFullYear()} Swarm</p>
        </div>
      </footer>
    </>
  );
}
