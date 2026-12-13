import { useEffect, useState } from "react";
import { detectPlatform, detectPlatformSync, type PlatformInfo } from "../lib/platform";

/** Sync guess on first render, upgraded once client hints resolve. */
export function usePlatform(): PlatformInfo {
  const [info, setInfo] = useState<PlatformInfo>(() =>
    typeof navigator === "undefined" ? { os: "unknown" } : detectPlatformSync(navigator),
  );
  useEffect(() => {
    let live = true;
    void detectPlatform(navigator).then((next) => {
      if (live) setInfo(next);
    });
    return () => {
      live = false;
    };
  }, []);
  return info;
}
