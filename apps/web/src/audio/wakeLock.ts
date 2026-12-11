let sentinel: WakeLockSentinel | null = null;
let unsupported = false;

export function isWakeLockUnsupported(): boolean {
  return unsupported || !("wakeLock" in navigator);
}

export async function requestWakeLock(): Promise<boolean> {
  if (!("wakeLock" in navigator)) {
    unsupported = true;
    return false;
  }
  try {
    sentinel = await navigator.wakeLock.request("screen");
    sentinel.addEventListener("release", () => {
      sentinel = null;
    });
    return true;
  } catch {
    unsupported = true;
    return false;
  }
}

export function installWakeLockVisibilityHandler(): () => void {
  const onVis = () => {
    if (document.visibilityState === "visible") {
      void requestWakeLock();
    }
  };
  document.addEventListener("visibilitychange", onVis);
  return () => document.removeEventListener("visibilitychange", onVis);
}
