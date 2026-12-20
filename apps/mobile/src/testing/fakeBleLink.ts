import type { BleLinkPort } from "../ble/BleSocket";

export interface FakeBleLink extends BleLinkPort {
  opened: string[];
  written: Uint8Array[];
  closed: number;
  emitOpen(): void;
  emitData(b: Uint8Array): void;
  emitClose(reason?: string): void;
}

/** A stand-in for the native Bluetooth link: records what the socket does, lets a test play the radio. */
export function createFakeBleLink(): FakeBleLink {
  const open = new Set<() => void>();
  const data = new Set<(b: Uint8Array) => void>();
  const close = new Set<(r?: string) => void>();
  const link: FakeBleLink = {
    opened: [],
    written: [],
    closed: 0,
    open: (code) => void link.opened.push(code),
    write: (b) => void link.written.push(b),
    close: () => void link.closed++,
    onOpen: (l) => (open.add(l), () => void open.delete(l)),
    onData: (l) => (data.add(l), () => void data.delete(l)),
    onClose: (l) => (close.add(l), () => void close.delete(l)),
    emitOpen: () => [...open].forEach((l) => l()),
    emitData: (b) => [...data].forEach((l) => l(b)),
    emitClose: (r) => [...close].forEach((l) => l(r)),
  };
  return link;
}
