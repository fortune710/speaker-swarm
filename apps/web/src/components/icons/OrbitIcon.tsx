import { IconBase, type IconProps } from "./IconBase";

export function OrbitIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <ellipse cx="12" cy="12" rx="9.5" ry="5"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/><circle cx="20" cy="9.6" r="1.5" fill="currentColor"/>
    </IconBase>
  );
}
