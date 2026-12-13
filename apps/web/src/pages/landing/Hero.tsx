import { ScrollReveal } from "@/components/motion/scroll-reveal";
import { HeroDemo } from "./HeroDemo";
import { DownloadButton } from "./DownloadButton";
import { WebButton } from "./WebButton";

export function Hero() {
  return (
    <section className="relative overflow-hidden px-4 pb-20 pt-20 text-center sm:px-6 sm:pt-28">
      <div
        className="pointer-events-none absolute inset-0 opacity-80"
        aria-hidden
        style={{
          background:
            "radial-gradient(700px 420px at 95% 30%, rgba(83,157,245,0.1), transparent 50%)",
        }}
      />
      <div className="relative z-10 mx-auto max-w-3xl">
        <ScrollReveal>
          <span className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-1.5 text-xs font-extrabold uppercase tracking-[0.14em] text-on-accent shadow-[0_0_32px_rgba(30,215,96,0.4)]">
            <span className="relative flex h-2 w-2">
              <span className="absolute inset-0 animate-ping rounded-full bg-black/50" />
              <span className="relative h-2 w-2 rounded-full bg-black" />
            </span>
            No install required for guests
          </span>
          <h1 className="mt-6 mb-0 font-display text-5xl font-extrabold leading-[1.02] tracking-tight text-ink sm:text-7xl">
            Every phone in the room,
            <span className="text-accent"> one speaker.</span>
          </h1>
          <p className="mx-auto mt-6 mb-0 max-w-xl text-lg leading-relaxed text-muted">
            Swarm turns phones, tablets and laptops into a synchronized surround
            system. Start a room, connect nearby devices, and hit play.
          </p>
          <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
            <DownloadButton size="lg" variant="primary" />
            <WebButton size="lg" variant="outline" />
          </div>
        </ScrollReveal>
      </div>
      <ScrollReveal delay={0.1} className="relative z-10 mx-auto max-w-4xl">
        <HeroDemo />
      </ScrollReveal>
    </section>
  );
}
