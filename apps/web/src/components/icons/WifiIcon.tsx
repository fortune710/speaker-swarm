import { IconBase, type IconProps } from "./IconBase";

export function WifiIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M2.5 9a14 14 0 0119 0M5.5 12.5a9.5 9.5 0 0113 0M8.7 15.8a5 5 0 016.6 0"/><circle cx="12" cy="19" r="1.2" fill="currentColor"/>
    </IconBase>
  );
}
