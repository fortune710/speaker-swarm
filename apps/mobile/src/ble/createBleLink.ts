import { base64ToBytes, bytesToBase64 } from "../capture/base64";
import type { BleLinkPort } from "./BleSocket";

/** What the native module offers for the Bluetooth data link (data travels as base64). */
export interface NativeBleLink {
  open(code: string): void;
  write(base64: string): void;
  close(): void;
  onOpen(l: () => void): () => void;
  onData(l: (base64: string) => void): () => void;
  onClose(l: (reason?: string) => void): () => void;
}

/** The link port for BleSocket, or null when this binary has no native Bluetooth link. */
export function createBleLink(native: NativeBleLink | null): BleLinkPort | null {
  if (!native) return null;
  return {
    open: (code) => native.open(code),
    write: (bytes) => native.write(bytesToBase64(bytes)),
    close: () => native.close(),
    onOpen: (l) => native.onOpen(l),
    onData: (l) => native.onData((b64) => l(base64ToBytes(b64))),
    onClose: (l) => native.onClose(l),
  };
}
