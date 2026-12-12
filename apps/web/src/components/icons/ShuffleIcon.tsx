import { IconBase, type IconProps } from "./IconBase";

export function ShuffleIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M16 3.5h4.5V8M4 20l16.5-16.5M20.5 16v4.5H16M14.5 14.5l6 6M4 4l5 5"/>
    </IconBase>
  );
}
