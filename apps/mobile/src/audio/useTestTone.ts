import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useCallback, useEffect } from "react";

import TONE from "../../assets/audio/test-tone.wav";

/**
 * Loops a bundled 440 Hz tone so the spike can be tested with the screen
 * locked. Registers lock-screen controls while playing.
 */
export function useTestTone() {
  const player = useAudioPlayer(TONE);
  const status = useAudioPlayerStatus(player);

  useEffect(() => {
    player.loop = true;
  }, [player]);

  const toggle = useCallback(() => {
    if (player.playing) {
      player.pause();
      player.clearLockScreenControls();
    } else {
      player.play();
      player.setActiveForLockScreen(true, { title: "Swarm Speaker test tone", artist: "440 Hz" });
    }
  }, [player]);

  return { playing: status.playing, currentTime: status.currentTime, toggle };
}
