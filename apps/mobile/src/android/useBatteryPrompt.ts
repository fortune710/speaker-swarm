import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Device from "expo-device";
import * as IntentLauncher from "expo-intent-launcher";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform } from "react-native";

import { APP_PACKAGE } from "@/config/app";

import { isIgnoringBatteryOptimizations } from "../../modules/swarm-audio";
import { createBatteryPrompt } from "./batteryOptimization";

/** State for the battery-saver card on the Room screen (Android only). */
export function useBatteryPrompt() {
  const prompt = useMemo(
    () =>
      createBatteryPrompt({
        platform: Platform.OS,
        packageName: APP_PACKAGE,
        manufacturer: Device.manufacturer,
        storage: {
          get: (key) => AsyncStorage.getItem(key),
          set: (key, value) => AsyncStorage.setItem(key, value),
        },
        isIgnoringOptimizations: isIgnoringBatteryOptimizations,
        startActivity: (action, params) => IntentLauncher.startActivityAsync(action, params),
      }),
    [],
  );
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void prompt.shouldShow().then((show) => {
      if (!cancelled) setVisible(show);
    });
    return () => {
      cancelled = true;
    };
  }, [prompt]);

  const openSettings = useCallback(async () => {
    const result = await prompt.openSettings();
    if (result !== "failed") setVisible(false);
  }, [prompt]);

  const notNow = useCallback(() => {
    prompt.snooze();
    setVisible(false);
  }, [prompt]);

  const dontAskAgain = useCallback(async () => {
    await prompt.dontAskAgain();
    setVisible(false);
  }, [prompt]);

  return { visible, hint: prompt.hint, openSettings, notNow, dontAskAgain };
}
