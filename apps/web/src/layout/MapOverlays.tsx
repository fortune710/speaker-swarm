import type { ReactNode } from "react";
import { MicBar } from "@/components/ui/MicBar";

/** Floating labels around the room map (mockup `.mapov`, `.maphint`, `.mapsc`). */
export function MapFrame({
  caption,
  hint,
  micOn,
  children,
}: {
  caption: string;
  hint: ReactNode;
  micOn: boolean;
  children: ReactNode;
}) {
  return (
    <div className="relative">
      {children}
      <div className="pointer-events-none absolute left-3.5 top-3 z-[5] text-xs text-muted">
        {caption}
      </div>
      {micOn && (
        <div className="absolute left-1/2 top-3 z-[6] -translate-x-1/2">
          <MicBar>Mic on for calibration</MicBar>
        </div>
      )}
      <div className="pointer-events-none absolute bottom-3 left-3.5 z-[5] rounded-pill bg-panel/80 px-3 py-1.5 text-xs text-muted">
        {hint}
      </div>
    </div>
  );
}
