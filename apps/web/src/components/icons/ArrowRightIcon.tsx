import { IconBase, type IconProps } from "./IconBase";

export function ArrowRightIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M5 12h14" /><path d="m13 6 6 6-6 6" />
    </IconBase>
  );
}
