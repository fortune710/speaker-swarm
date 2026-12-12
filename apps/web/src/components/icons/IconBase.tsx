import type { SVGProps } from "react";

export type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  /** Pixel size; defaults to 20. */
  size?: number;
};

/** Shared 24x24 stroke icon shell (currentColor, round caps). */
export function IconBase({
  size = 20,
  className,
  children,
  ...rest
}: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={["block flex-none", className].filter(Boolean).join(" ")}
      {...rest}
    >
      {children}
    </svg>
  );
}
