import type { ReactNode } from "react";
import { ScrollReveal } from "@/components/motion/scroll-reveal";
import { BtIcon, LinkIcon, PlayIcon } from "../../components/icons";

const STEPS: { icon: ReactNode; title: string; body: string; tag?: string }[] = [
  {
    icon: <LinkIcon size={18} />,
    title: "Connect your devices",
    body: "On the web, start a room and share the code or QR so friends can join from their browser. Nothing to install on their end.",
  },
  {
    icon: <BtIcon size={18} />,
    title: "Or transmit over Bluetooth",
    body: "On desktop, pair nearby speakers and phones directly. No room code, no Wi-Fi needed.",
    tag: "Coming to desktop",
  },
  {
    icon: <PlayIcon size={18} />,
    title: "Press play",
    body: "Every device plays in sync. Spin sound around the room, throw it across devices, or keep it static.",
  },
];

export function HowItWorks() {
  return (
    <section id="how" className="mx-auto max-w-5xl scroll-mt-20 px-4 py-20 sm:px-6">
      <ScrollReveal>
        <h2 className="m-0 text-center font-display text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
          Two ways in, one synchronized room
        </h2>
      </ScrollReveal>
      <ol className="m-0 mt-12 grid list-none gap-6 p-0 md:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <ScrollReveal delay={i * 0.08} className="h-full">
              <div className="flex h-full flex-col rounded-2xl border border-border-strong bg-panel p-6">
                <span className="grid h-10 w-10 place-items-center rounded-full bg-accent text-on-accent">
                  {s.icon}
                </span>
                <h3 className="mt-4 mb-1 text-lg font-semibold text-ink">{s.title}</h3>
                <p className="m-0 text-sm leading-relaxed text-muted">{s.body}</p>
                {s.tag && (
                  <span className="mt-4 w-fit rounded-full border border-accent/40 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-accent">
                    {s.tag}
                  </span>
                )}
              </div>
            </ScrollReveal>
          </li>
        ))}
      </ol>
    </section>
  );
}
