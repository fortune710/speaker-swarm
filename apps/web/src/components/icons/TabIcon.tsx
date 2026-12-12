import { IconBase, type IconProps } from "./IconBase";

export function TabIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 9h18M7 4.5v4.5"/>
    </IconBase>
  );
}
