import { IconBase, type IconProps } from "./IconBase";

export function SpeakerIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <rect x="6" y="2.5" width="12" height="19" rx="3"/><circle cx="12" cy="14" r="3.3"/><circle cx="12" cy="7" r="1"/>
    </IconBase>
  );
}
