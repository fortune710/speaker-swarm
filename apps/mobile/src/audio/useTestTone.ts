import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useCallback, useEffect, useState } from "react";

import TONE from "../../assets/audio/test-tone.wav";

/**
 * Loops a bundled 440 Hz tone so the spike can be tested with the screen
 * locked. Registers lock-screen controls while playing.
 */
export function useTestTone() {
  const player = useAudioPlayer(TONE);
  const status = useAudioPlayerStatus(player);

  const [loop, setLoop] = useState(true);

  useEffect(() => {
    player.loop = loop;
  }, [player, loop]);

  const toggle = useCallback(() => {
    if (player.playing) {
      player.pause();
      player.clearLockScreenControls();
    } else {
      // A finished (non-looping) tone sits at its end, so play() would do
      // nothing: restart it. A merely paused tone resumes where it stopped.
      const finished = player.duration > 0 && player.currentTime >= player.duration - 0.05;
      if (finished) void player.seekTo(0);
      player.play();
      player.setActiveForLockScreen(true, { title: "Swarm Speaker test tone", artist: "440 Hz" });
    }
  }, [player]);

  return { playing: status.playing, currentTime: status.currentTime, toggle, loop, setLoop };
}
