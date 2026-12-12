import { IconBase, type IconProps } from "./IconBase";

export function RadarIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l6-6"/>
    </IconBase>
  );
}
