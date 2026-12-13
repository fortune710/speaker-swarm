import type { ComponentType } from "react";
import { Button, ButtonLink } from "@/components/motion/button/base";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/motion/dropdown-menu";
import {
  AndroidIcon,
  AppleIcon,
  ChevIcon,
  DownloadIcon,
  IosIcon,
  LinuxIcon,
  WindowsIcon,
} from "../../components/icons";
import type { IconProps } from "../../components/icons/IconBase";
import { usePlatform } from "../../hooks/usePlatform";
import { DOWNLOADS, type DownloadOS } from "../../lib/downloads";
import { OS_LABEL } from "../../lib/platform";

const ORDER: DownloadOS[] = ["macos", "windows", "linux", "ios", "android"];
const OS_ICON: Record<DownloadOS, ComponentType<IconProps>> = {
  macos: AppleIcon,
  windows: WindowsIcon,
  linux: LinuxIcon,
  ios: IosIcon,
  android: AndroidIcon,
};

type Variant = "primary" | "outline" | "secondary";

/**
 * Split download button: the main half downloads for the detected OS, the
 * chevron half opens every platform in case detection guessed wrong. When no
 * build matches (unknown systems), one button opens the menu.
 */
export function DownloadButton({
  size = "md",
  variant = "outline",
}: {
  size?: "sm" | "md" | "lg";
  variant?: Variant;
}) {
  const { os } = usePlatform();
  const detected = os in DOWNLOADS ? (os as DownloadOS) : null;
  const Icon = detected ? OS_ICON[detected] : DownloadIcon;
  const iconSize = size === "lg" ? 18 : 16;

  const menu = (
    <DropdownMenuContent align="end">
      {ORDER.map((id) => {
        const ItemIcon = OS_ICON[id];
        return (
          <DropdownMenuItem
            key={id}
            textValue={DOWNLOADS[id].label}
            onSelect={() => window.open(DOWNLOADS[id].href, "_blank", "noopener")}
          >
            <span className="flex items-center gap-2.5">
              <ItemIcon size={16} />
              Download for {DOWNLOADS[id].label}
            </span>
          </DropdownMenuItem>
        );
      })}
    </DropdownMenuContent>
  );

  if (!detected) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger>
          <Button variant={variant} size={size}>
            <Icon size={iconSize} />
            Download app
            <ChevIcon size={14} className="rotate-90" />
          </Button>
        </DropdownMenuTrigger>
        {menu}
      </DropdownMenu>
    );
  }

  return (
    <div className="inline-flex items-stretch">
      <ButtonLink
        href={DOWNLOADS[detected].href}
        target="_blank"
        rel="noreferrer"
        variant={variant}
        size={size}
        className="rounded-r-none border-r-0 pr-4"
      >
        <Icon size={iconSize} />
        Download for {OS_LABEL[detected]}
      </ButtonLink>
      <span
        aria-hidden
        className={variant === "primary" ? "w-px bg-black/20" : "w-px bg-border"}
      />
      <DropdownMenu>
        <DropdownMenuTrigger>
          <Button
            variant={variant}
            size={size}
            aria-label="Download for another platform"
            className="rounded-l-none border-l-0 px-2.5"
          >
            <ChevIcon size={14} className="rotate-90" />
          </Button>
        </DropdownMenuTrigger>
        {menu}
      </DropdownMenu>
    </div>
  );
}
