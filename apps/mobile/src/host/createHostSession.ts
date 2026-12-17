import type { ClockService } from "@swarm/core/clock";
import { encodePcm16Payload } from "@swarm/core/stream";

import { nativeHost, type NowPlaying } from "../../modules/swarm-audio";
import { createCaptureApi } from "../capture/nativeCapture";
import { SystemCapture, type CaptureApi } from "../capture/SystemCapture";
import { combineNowPlaying } from "../nowplaying/combineNowPlaying";
import { NowPlayingTracker, type NowPlayingApi } from "../nowplaying/NowPlayingTracker";
import { realTimers } from "../playback/timers";
import type { SignalingClient } from "../signaling/SignalingClient";
import { HostSession } from "./HostSession";
import { LiveStreamHost } from "./LiveStreamHost";
import { uploadAsset } from "./uploadAsset";

/** Used on builds without native capture: reports "not supported" instead of crashing. */
const unsupportedCapture: CaptureApi = {
  supported: () => false,
  start: async () => {
    throw new Error("System audio capture is not available in this build");
  },
  stop: async () => {},
  nowMs: () => 0,
  onFrame: () => () => {},
  onState: () => () => {},
  onWarning: () => () => {},
  onError: () => () => {},
};

export function createHostSession(o: {
  client: SignalingClient;
  clock: ClockService;
  origin: string;
  room: { code: string; nodeId: string; resumeToken: string };
  onNowPlaying: (n: NowPlaying | null) => void;
  /** More players than the OS reports itself (Spotify on iOS). */
  extraNowPlaying?: NowPlayingApi[];
}): HostSession {
  const { client, clock } = o;
  const hostNowMs = () => clock.hostTimeNow();
  const live = new LiveStreamHost({
    transport: {
      sendJson: (m) => client.send(m as never),
      sendBinary: (d) => void client.sendBinary(d),
    },
    encoder: { encode: encodePcm16Payload },
  });
  const nowPlaying = new NowPlayingTracker({
    api: combineNowPlaying([
      {
        current: async () => (await nativeHost?.nowPlayingCurrent()) ?? null,
        control: async (c) => (await nativeHost?.nowPlayingControl(c)) ?? false,
      },
      ...(o.extraNowPlaying ?? []),
    ]),
    timers: realTimers,
    onChange: o.onNowPlaying,
  });
  return new HostSession({
    send: (m) => client.send(m as never),
    onMessage: (h) => client.onMessage(h as never),
    live,
    capture: new SystemCapture({ api: createCaptureApi() ?? unsupportedCapture, hostNowMs }),
    nowPlaying,
    hostNowMs,
    upload: (f) =>
      uploadAsset({
        origin: o.origin,
        code: o.room.code,
        nodeId: o.room.nodeId,
        resumeToken: o.room.resumeToken,
        file: { uri: f.uri, mime: f.mime },
      }),
  });
}
