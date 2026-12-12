import { IconBase, type IconProps } from "./IconBase";

export function HeartIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <IconBase {...props}>
      <path
        d="M12 20s-7.5-4.5-7.5-10A4.3 4.3 0 0112 7.3 4.3 4.3 0 0119.5 10c0 5.5-7.5 10-7.5 10z"
        fill={filled ? "currentColor" : "none"}
      />
    </IconBase>
  );
}
