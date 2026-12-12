import { IconBase, type IconProps } from "./IconBase";

export function PauseIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" fill="currentColor" stroke="none"/>
    </IconBase>
  );
}
