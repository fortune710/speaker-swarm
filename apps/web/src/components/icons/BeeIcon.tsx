import { IconBase, type IconProps } from "./IconBase";

export function BeeIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <ellipse cx="12" cy="14" rx="4.5" ry="5.5"/><path d="M7.8 12.5h8.4M7.8 15.5h8.4"/><path d="M10 8.5C8 5 4 5.5 4.5 8.5S9 10 10 9M14 8.5c2-3.5 6-3 5.5 0S15 10 14 9"/>
    </IconBase>
  );
}
