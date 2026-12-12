import type { DemoId } from "../audio/demoAssets";
import type { ArtworkVariant } from "@/components/ui/Artwork";
import { Button } from "@/components/ui/Button";
import { DemoTile } from "./DemoTile";

const DEMOS: Array<{
  id: DemoId | "soundboard";
  title: string;
  subtitle: string;
  variant: ArtworkVariant;
}> = [
  { id: "flying_bee", title: "Flying Bee", subtitle: "Orbiting buzz", variant: "bee" },
  { id: "rolling_thunder", title: "Rolling Thunder", subtitle: "Room sweep", variant: "thunder" },
  { id: "ping_pong", title: "Ping-Pong", subtitle: "Bounce pass", variant: "ping" },
  { id: "soundboard", title: "Soundboard", subtitle: "One-shots", variant: "board" },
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
    <section id="panel-demo">
      <div className="mb-2.5 flex items-baseline justify-between">
        <h2 className="m-0 text-xl font-bold tracking-[-0.3px] text-ink">
          60-second demo pack
        </h2>
        <Button size="sm" variant="ghost" onClick={onUploadClick} disabled={disabled}>
          Local audio
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2.5 min-[1600px]:grid-cols-4">
        {DEMOS.map((demo) => (
          <DemoTile
            key={demo.id}
            title={demo.title}
            subtitle={demo.subtitle}
            variant={demo.variant}
            disabled={disabled}
            onClick={() => {
              if (demo.id === "soundboard") onOpenSoundboard();
              else onPlayDemo(demo.id);
            }}
          />
        ))}
      </div>
      {fileError && <p className="mt-2 text-sm text-danger">{fileError}</p>}
    </section>
  );
}
