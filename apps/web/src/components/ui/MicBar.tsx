import { MicIcon } from "@/components/icons";
import { cn } from "@/lib/utils";

/** Orange "mic is on" capsule shown while calibrating. */
export function MicBar({
  children = "Mic on for calibration",
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "inline-flex items-center gap-2.5 rounded-pill bg-warn px-3.5 py-2 text-[13px] font-bold text-black shadow-dialog",
        className,
      )}
    >
      <MicIcon size={16} />
      {children}
    </div>
  );
}
