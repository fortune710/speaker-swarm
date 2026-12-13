import { setAudioModeAsync } from "expo-audio";

/**
 * Audio session for background playback (P3-01 spike).
 *
 * - `shouldPlayInBackground` keeps playback alive when the app is backgrounded
 *   or the screen locks (iOS `UIBackgroundModes: audio`, Android foreground service).
 * - `doNotMix` is required for lock-screen controls and sustained Android
 *   background playback (the OS stops it after ~3 min otherwise).
 */
export async function configureAudioSession(): Promise<void> {
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: "doNotMix",
      allowsRecording: false,
    });
  } catch (error) {
    console.warn("[audio] failed to configure audio session", error);
  }
}
