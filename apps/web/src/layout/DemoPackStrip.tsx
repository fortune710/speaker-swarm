import { clsx } from "clsx";
import type { DemoId } from "../audio/demoAssets";
import { PillButton } from "../components/ui/PillButton";
import { PanelCard } from "../components/ui/PanelCard";

const DEMOS: Array<{
  id: DemoId | "soundboard";
  title: string;
  subtitle: string;
  gradient: string;
}> = [
  {
    id: "flying_bee",
    title: "Flying Bee",
    subtitle: "Orbiting buzz",
    gradient: "from-[#f6d365] via-[#fda085] to-[#fbc2eb]",
  },
  {
    id: "rolling_thunder",
    title: "Rolling Thunder",
    subtitle: "Room sweep",
    gradient: "from-[#667eea] via-[#764ba2] to-[#1e3a5f]",
  },
  {
    id: "ping_pong",
    title: "Ping-Pong",
    subtitle: "Bounce pass",
    gradient: "from-[#11998e] via-[#38ef7d] to-[#1ed760]",
  },
  {
    id: "soundboard",
    title: "Soundboard",
    subtitle: "One-shots",
    gradient: "from-[#ff6a88] via-[#ff99ac] to-[#f9d423]",
  },
];

export function DemoPackStrip({
  onPlayDemo,
  onOpenSoundboard,
  onUploadClick,
  fileError,
  disabled,
}: {
  onPlayDemo: (id: DemoId) => void;
  onOpenSoundboard: () => void;
  onUploadClick: () => void;
  fileError?: string | null;
  disabled?: boolean;
}) {
  return (
    <PanelCard
      id="panel-demo"
      title="60-second demo pack"
      action={
        <PillButton size="sm" variant="outline" onClick={onUploadClick} disabled={disabled}>
          Local audio
        </PillButton>
      }
    >
      <div className="flex gap-3 overflow-x-auto pb-1 scrollbar-thin">
        {DEMOS.map((demo) => (
          <button
            key={demo.id}
            type="button"
            disabled={disabled}
            className={clsx(
              "group w-36 shrink-0 text-left transition disabled:opacity-50",
            )}
            onClick={() => {
              if (demo.id === "soundboard") onOpenSoundboard();
              else onPlayDemo(demo.id);
            }}
          >
            <div
              className={clsx(
                "aspect-square rounded-md bg-gradient-to-br shadow-card transition group-hover:scale-[1.02]",
                demo.gradient,
              )}
            />
            <div className="mt-2 text-sm font-bold text-ink">{demo.title}</div>
            <div className="text-xs text-muted">{demo.subtitle}</div>
          </button>
        ))}
      </div>
      {fileError && <p className="mt-2 text-sm text-danger">{fileError}</p>}
    </PanelCard>
  );
}
