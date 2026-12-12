import { IconBase, type IconProps } from "./IconBase";

export function SplitIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M12 3v18"/><path d="M4 8.5h4M4 12h5M4 15.5h4M16 8.5h4M15 12h5M16 15.5h4"/>
    </IconBase>
  );
}
