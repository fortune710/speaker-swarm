import { PauseIcon, PlayIcon } from "@/components/icons";
import { IconButton } from "./IconButton";

/** White circular play/pause toggle used in the transport bar. */
export function PlayButton({
  playing,
  disabled,
  onClick,
}: {
  playing: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <IconButton
      label={playing ? "Pause" : "Play"}
      tone="white"
      disabled={disabled}
      onClick={onClick}
    >
      {playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
    </IconButton>
  );
}
