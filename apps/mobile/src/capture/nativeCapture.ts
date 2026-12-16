import { nativeHost } from "../../modules/swarm-audio";
import { base64ToBytes } from "./base64";
import type { CaptureApi } from "./SystemCapture";

/** The native system-audio capture as a `CaptureApi`, or null on a build without it. */
export function createCaptureApi(): CaptureApi | null {
  const n = nativeHost;
  if (!n) return null;
  return {
    supported: () => n.captureSupported(),
    start: () => n.captureStart(),
    stop: () => n.captureStop(),
    nowMs: () => n.captureNowMs(),
    onFrame: (l) => n.onCaptureData((d) => l(base64ToBytes(d.data), d.hostTimeMs)),
    onState: (l) => n.onCaptureState((d) => l(d.state as never)),
    onWarning: (l) => n.onCaptureWarning((d) => l(d.message)),
    onError: (l) => n.onCaptureError((d) => l(d.message)),
  };
}
