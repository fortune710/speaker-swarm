import { IconBase, type IconProps } from "./IconBase";

export function ShareIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M12 15V3.5M7.5 8L12 3.5 16.5 8"/><path d="M5 12.5V19a1.5 1.5 0 001.5 1.5h11A1.5 1.5 0 0019 19v-6.5"/>
    </IconBase>
  );
}
