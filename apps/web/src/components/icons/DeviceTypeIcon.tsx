import { LaptopIcon } from "./LaptopIcon";
import { PhoneIcon } from "./PhoneIcon";
import { SpeakerIcon } from "./SpeakerIcon";
import { TabletIcon } from "./TabletIcon";
import type { IconProps } from "./IconBase";

export type DeviceKind = "laptop" | "phone" | "tablet" | "speaker";

/** Picks a device glyph from a kind; unknown kinds fall back to a speaker. */
export function DeviceTypeIcon({ kind, ...props }: IconProps & { kind: DeviceKind }) {
  switch (kind) {
    case "laptop":
      return <LaptopIcon {...props} />;
    case "phone":
      return <PhoneIcon {...props} />;
    case "tablet":
      return <TabletIcon {...props} />;
    default:
      return <SpeakerIcon {...props} />;
  }
}
