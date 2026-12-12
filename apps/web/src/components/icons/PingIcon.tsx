import { IconBase, type IconProps } from "./IconBase";

export function PingIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <circle cx="7" cy="16" r="3"/><path d="M14 4l6 6-4.5 4.5a3 3 0 01-4.2 0l-1.8-1.8a3 3 0 010-4.2z"/>
    </IconBase>
  );
}
