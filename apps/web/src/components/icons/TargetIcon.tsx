import { IconBase, type IconProps } from "./IconBase";

export function TargetIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.6"/><path d="M12 1.8v3.2M12 19v3.2M1.8 12H5M19 12h3.2"/>
    </IconBase>
  );
}
