import type { PlaybackStatus } from "@/playback/PlaybackSession";

export interface SyncLocksNative {
  acquireSyncLocks(): void;
  releaseSyncLocks(): void;
}

export interface SyncLocksOptions {
  native: SyncLocksNative;
  /** `Platform.OS`; the locks only exist on Android. */
  platform: string;
  warn?: (message: string) => void;
}

export interface SyncLocks {
  /** Follow the playback status: held from first playing until error/idle/dispose. */
  update(status: PlaybackStatus): void;
  readonly isHeld: boolean;
  dispose(): void;
}

/**
 * A partial wake lock plus a Wi-Fi lock keep the CPU and radio awake so the
 * drift loop and clock pings keep running with the screen off. They are held
 * for the whole time the node is part of live playback (including paused and
 * interrupted, so a resume is already in sync) and released the moment it is not.
 */
export function createSyncLocks(opts: SyncLocksOptions): SyncLocks {
  const warn = opts.warn ?? console.warn;
  const enabled = opts.platform === "android";
  let held = false;
  let disposed = false;

  const release = () => {
    if (!held) return;
    held = false;
    try {
      opts.native.releaseSyncLocks();
    } catch (e) {
      warn(`[sync-locks] release failed: ${String(e)}`);
    }
  };

  return {
    get isHeld() {
      return held;
    },
    update(status) {
      if (!enabled || disposed) return;
      if (status === "idle" || status === "error") {
        release();
        return;
      }
      if (status === "playing" && !held) {
        try {
          opts.native.acquireSyncLocks();
          held = true;
        } catch (e) {
          warn(`[sync-locks] acquire failed: ${String(e)}`);
        }
      }
    },
    dispose() {
      disposed = true;
      release();
    },
  };
}
