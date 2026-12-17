import { defaultChirpSpec, renderChirp } from "@swarm/core";
import type { ClockService } from "@swarm/core/clock";
import { requestRecordingPermissionsAsync } from "expo-audio";

import { nativeMicModule, nativePlayer } from "../../modules/swarm-audio";
import { nowMs } from "../room/clock";
import { realTimers } from "../playback/timers";
import { monoToPcm16Stereo } from "./chirpPcm";
import { MobileCalibrationSession, type CalibrationClient } from "./MobileCalibrationSession";
import { createNativeMic } from "./nativeMic";

const SAMPLE_RATE = 48_000;

/**
 * Builds the calibration session for this device from the real native mic and player.
 * Returns null when this binary has no native mic (older dev client): the node then answers
 * `calib.ready` with `mic: "error"` through the caller.
 */
export function createCalibration(opts: {
  client: CalibrationClient;
  getNodeId: () => string | undefined;
  clock: ClockService;
}): MobileCalibrationSession | null {
  const mic = nativeMicModule;
  if (!mic) return null;

  // Native chunk times are on the module's own monotonic clock. Anchor them to the room's host
  // clock at the first chunk; a constant offset cancels in the TDoA between emitters.
  let anchor: number | null = null;
  const nativeToHostMs = (nativeMs: number) => {
    anchor ??= opts.clock.localToHost(nowMs()) - nativeMs;
    return nativeMs + anchor;
  };

  const port = createNativeMic({
    api: {
      start: () => {
        anchor = null;
        return mic.start();
      },
      stop: () => mic.stop(),
      onChunk: (l) => mic.onChunk(l),
    },
    requestPermission: async () => (await requestRecordingPermissionsAsync()).granted,
    nativeToHostMs,
  });

  return new MobileCalibrationSession({
    client: opts.client,
    getNodeId: opts.getNodeId,
    mic: port,
    timers: realTimers,
    nowHostMs: () => opts.clock.hostTimeNow(),
    sampleRate: SAMPLE_RATE,
    emitChirp: async (spec) => {
      const pcm = monoToPcm16Stereo(renderChirp(spec ?? defaultChirpSpec(), SAMPLE_RATE));
      nativePlayer?.pushPcm(pcm, opts.clock.hostTimeNow());
    },
  });
}
