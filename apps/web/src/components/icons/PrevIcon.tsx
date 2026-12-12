import { IconBase, type IconProps } from "./IconBase";

export function PrevIcon(props: IconProps) {
  return (
    <IconBase {...props}>
      <path d="M6 5h2.2v14H6zM19 5.5v13L9.6 12z" fill="currentColor" stroke="none"/>
    </IconBase>
  );
}
