import { resolveAssetUrl } from "@/lib/joinLink";
import { AssetStore } from "@/playback/AssetStore";
import {
  PlaybackSession,
  type PlaybackState,
  type SessionInput,
  type SessionOutput,
} from "@/playback/PlaybackSession";
import type { PlayerPort } from "@/playback/PlayerPort";
import { ScheduleResolver, type ScheduleClock } from "@/playback/ScheduleResolver";
import { realTimers, type Timers } from "@/playback/timers";
import type { PlaybackStatus } from "@/playback/PlaybackSession";

import { nowMs } from "./clock";

/** Samples the clock needs before playback is scheduled against it. */
export const MIN_CLOCK_SAMPLES = 3;

export interface RoomPlaybackOptions {
  clock: ScheduleClock & { quality(): { samples: number } };
  /** http(s) origin of the room server, to resolve relative asset URLs. */
  origin: () => string | undefined;
  send: (message: SessionOutput) => void;
  onChange: (state: PlaybackState) => void;
  /** Room code, shown on the lock screen. */
  roomCode: string;
  /** The OS audio service was reset: re-apply the audio session settings. */
  onAudioReset?: () => void;
  createPlayer: () => PlayerPort;
  /** Android wake/Wi-Fi locks; follows the playback status and is released on dispose. */
  locks?: { update(status: PlaybackStatus): void; dispose(): void };
  now?: () => number;
  timers?: Timers;
}

export interface RoomPlayback {
  /** Feed every server message; only asset and transport messages are acted on. */
  handleMessage(message: { type: string }): void;
  /** Re-align playback with the shared timeline. */
  resync(): void;
  /** Call as clock estimates arrive: playback that was waiting for a trusted clock starts then. */
  notifyClock(): void;
  dispose(): void;
}

/** One room's playback: connects server messages to a `PlaybackSession`. */
export function createRoomPlayback(opts: RoomPlaybackOptions): RoomPlayback {
  const now = opts.now ?? nowMs;
  const resolver = new ScheduleResolver({ clock: opts.clock });
  const assets = new AssetStore({ createPlayer: opts.createPlayer, now });
  const confident = () => opts.clock.quality().samples >= MIN_CLOCK_SAMPLES;
  let wasConfident = confident();
  const session = new PlaybackSession({
    assets,
    resolver,
    now,
    timers: opts.timers ?? realTimers,
    send: opts.send,
    isClockConfident: confident,
    onChange: (state) => {
      opts.locks?.update(state.status);
      opts.onChange(state);
    },
    lockScreen: { title: "Swarm Speaker", artist: `Room ${opts.roomCode}` },
    onAudioReset: opts.onAudioReset,
  });

  return {
    handleMessage(message) {
      switch (message.type) {
        case "asset.load": {
          const m = message as unknown as { assetId: string; url: string; bytes?: number };
          const url = resolveAssetUrl(m.url, opts.origin());
          if (url === null) {
            opts.send({
              type: "asset.failed",
              assetId: m.assetId,
              reason: "No server address to download the audio from",
            });
            return;
          }
          session.handleMessage({ type: "asset.load", assetId: m.assetId, url, bytes: m.bytes });
          return;
        }
        case "transport.play":
        case "transport.pause":
        case "transport.seek":
        case "transport.state":
          session.handleMessage(message as unknown as SessionInput);
          return;
      }
    },
    resync: () => session.resync(),
    notifyClock() {
      const now = confident();
      if (now && !wasConfident) session.resync();
      wasConfident = now;
    },
    dispose() {
      session.dispose();
      opts.locks?.dispose();
    },
  };
}
