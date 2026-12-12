import { IconBase, type IconProps } from "./IconBase";

export function BtIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M7 7.5l10 9-5 4.5V3l5 4.5-10 9"/>
    </IconBase>
  );
}
