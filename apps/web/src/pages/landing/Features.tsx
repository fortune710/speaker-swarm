import { useState, type ReactNode } from "react";
import type { PresenceNode } from "@swarm/core";
import { LockIcon } from "@/components/icons";
import { ScrollReveal } from "@/components/motion/scroll-reveal";
import { QrCode } from "@/components/QrCode";
import { InviteCard } from "../../layout/sidebar/InviteCard";
import { SpeakersCard } from "../../layout/SpeakersCard";
import { SurroundCard } from "../../layout/SurroundCard";
import { NowPlaying } from "../../layout/transport/NowPlaying";
import { TransportControls } from "../../layout/transport/TransportControls";
import type { RepeatMode } from "../../lib/playlist";
import type { SurroundUiState } from "../../hooks/useRoom";
import { cn } from "@/lib/utils";

/* The visuals below are the app's real components fed with demo data, so the
   landing page always matches the product. */

const NOW = 0;
const NODES: PresenceNode[] = [
  { nodeId: "host", role: "host", displayName: "MacBook Pro", connected: true, lastSeenHostMs: NOW },
  { nodeId: "a", role: "node", displayName: "Ava's iPhone", connected: true, lastSeenHostMs: NOW, outputLatencyMs: 22 },
  { nodeId: "b", role: "node", displayName: "Den iPad", connected: true, lastSeenHostMs: NOW, outputLatencyMs: 31 },
  { nodeId: "c", role: "node", displayName: "Kitchen speaker", connected: true, lastSeenHostMs: NOW, outputLatencyMs: 140 },
];
const LATENCY = {
  host: { measuredOutputLatencyMs: 12, delayTrimMs: 0, skewWarning: false },
  a: { measuredOutputLatencyMs: 22, delayTrimMs: 3, skewWarning: false },
  b: { measuredOutputLatencyMs: 31, delayTrimMs: 1, skewWarning: false },
  c: { measuredOutputLatencyMs: 140, delayTrimMs: -18, skewWarning: false },
};

function SyncVisual() {
  return (
    <div className="pointer-events-none select-none">
      <SpeakersCard nodes={NODES} latencyByNode={LATENCY} isHost={false} onSetRole={() => {}} onSetDevice={() => {}} onNormalize={() => {}} onAdd={() => {}} />
    </div>
  );
}

function JoinVisual() {
  const [copied, setCopied] = useState(false);
  return (
    <InviteCard
      code="K7QM"
      joinUrl="https://swarm.app/join?c=K7QM"
      deviceCount={4}
      copied={copied}
      onCopy={() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      onShare={() => {}}
    />
  );
}

function ModesVisual() {
  const [s, setS] = useState<SurroundUiState>({
    enabled: true,
    presetId: "room_orbit",
    intensity: "balanced",
    speed: "medium",
    epochHostMs: 0,
  });
  return (
    <SurroundCard surround={s} onChange={(patch) => setS((p) => ({ ...p, ...patch }))} />
  );
}

function HostVisual() {
  const [playing, setPlaying] = useState(true);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>("off");
  const [fav, setFav] = useState(false);
  const [pos, setPos] = useState(21_000);
  return (
    <div className="flex flex-col items-center gap-5 rounded-lg bg-surface p-5">
      <NowPlaying
        title="Flying Bee"
        subtitle="60-second demo pack"
        artwork="bee"
        favorite={fav}
        canFavorite
        onToggleFavorite={() => setFav((v) => !v)}
      />
      <TransportControls
        playing={playing}
        positionMs={pos}
        durationMs={60_000}
        isHost
        hasTrack
        shuffle={shuffle}
        repeat={repeat}
        canShuffle
        canNext
        onPlayPause={() => setPlaying((v) => !v)}
        onSeek={setPos}
        onShuffle={() => setShuffle((v) => !v)}
        onPrev={() => setPos(0)}
        onNext={() => setPos(0)}
        onRepeat={() => setRepeat((r) => (r === "off" ? "all" : r === "all" ? "one" : "off"))}
      />
    </div>
  );
}

function BrowserVisual() {
  return (
    <div className="pointer-events-none select-none overflow-hidden rounded-lg border border-border-strong bg-surface">
      <div className="flex items-center gap-2 border-b border-border-strong px-3 py-2">
        <span className="flex gap-1.5" aria-hidden>
          <i className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
          <i className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
          <i className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
        </span>
        <span className="mx-auto rounded-full bg-elevated px-4 py-1 font-mono text-[11px] text-muted">
          swarm.app/join?c=K7QM
        </span>
      </div>
      <div className="grid grid-cols-[1fr_auto] items-center gap-4 p-5">
        <div>
          <p className="m-0 text-xs font-bold uppercase tracking-[1.4px] text-muted">Joined room</p>
          <p className="m-0 mt-1 font-mono text-3xl font-bold tracking-[0.18em] text-ink">K7QM</p>
          <p className="m-0 mt-2 flex items-center gap-2 text-xs text-muted">
            <span className="h-2 w-2 rounded-full bg-accent" /> Playing in sync · 3 ms
          </p>
        </div>
        <div className="h-20 w-20 overflow-hidden rounded-md bg-white p-1.5">
          <QrCode value="https://swarm.app/join?c=K7QM" />
        </div>
      </div>
    </div>
  );
}

function PrivateVisual() {
  return (
    <div className="flex h-full min-h-40 flex-col items-center justify-center gap-4 rounded-lg bg-surface p-6">
      <span className="grid h-14 w-14 place-items-center rounded-full bg-accent/15 text-accent shadow-[0_0_40px_rgba(30,215,96,0.25)]">
        <LockIcon size={26} />
      </span>
      <div className="flex flex-wrap justify-center gap-2 text-xs text-muted">
        {["Host → devices only", "Nothing stored", "No accounts"].map((t) => (
          <span key={t} className="rounded-full border border-border-strong px-3 py-1">
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

interface Tile {
  title: string;
  body: string;
  span: string;
  visual: ReactNode;
}

const TILES: Tile[] = [
  { title: "Join in seconds", body: "Guests scan a QR code or type a short room code, or pair over Bluetooth from desktop soon.", span: "lg:col-span-5", visual: <JoinVisual /> },
  { title: "Tight sync", body: "Clock-aligned playback trims every device, Bluetooth speakers included, to within a few milliseconds.", span: "lg:col-span-7", visual: <SyncVisual /> },
  { title: "Surround, Throw, Static", body: "Spin sound around the room, throw it across devices, or keep it fixed. Tune intensity and speed.", span: "lg:col-span-7", visual: <ModesVisual /> },
  { title: "Host controls", body: "Play, skip, shuffle and repeat for everyone, with mute and solo per speaker on the way.", span: "lg:col-span-5", visual: <HostVisual /> },
  { title: "Works in the browser", body: "Runs anywhere a modern browser does, with a desktop app for hosts who want it.", span: "lg:col-span-7", visual: <BrowserVisual /> },
  { title: "Private by design", body: "Audio streams from the host to the room. Nothing is stored on a server.", span: "lg:col-span-5", visual: <PrivateVisual /> },
];

export function Features() {
  return (
    <section id="features" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6">
      <ScrollReveal>
        <h2 className="m-0 text-center font-display text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
          Everything you need for a room full of speakers
        </h2>
      </ScrollReveal>
      <div className="mt-12 grid gap-4 lg:grid-cols-12">
        {TILES.map((t, i) => (
          <ScrollReveal key={t.title} delay={(i % 2) * 0.06} className={cn("min-w-0", t.span)}>
            <article className="flex h-full flex-col gap-5 rounded-3xl border border-border-strong bg-panel p-5">
              <div className="flex flex-1 flex-col justify-center">{t.visual}</div>
              <div>
                <h3 className="m-0 mb-1 text-base font-semibold text-ink">{t.title}</h3>
                <p className="m-0 text-sm leading-relaxed text-muted">{t.body}</p>
              </div>
            </article>
          </ScrollReveal>
        ))}
      </div>
    </section>
  );
}
