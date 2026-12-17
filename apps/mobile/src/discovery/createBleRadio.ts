import { PermissionsAndroid, Platform } from "react-native";

import { nativeBle } from "../../modules/swarm-audio";
import { blePermissionsFor } from "./permissions";
import type { BleRadio, BleRadioState } from "./types";

/** The device's BLE radio, or null when this binary has no native BLE support. */
export function createBleRadio(): BleRadio | null {
  const ble = nativeBle;
  if (!ble) return null;
  let offSighting: (() => void) | null = null;
  return {
    async getState() {
      return ble.state() as BleRadioState;
    },
    async requestPermission() {
      const wanted = blePermissionsFor(Platform.OS, Number(Platform.Version));
      if (wanted.length === 0) return true;
      const res = await PermissionsAndroid.requestMultiple(wanted as Parameters<typeof PermissionsAndroid.requestMultiple>[0]);
      return Object.values(res).every((r) => r === PermissionsAndroid.RESULTS.GRANTED);
    },
    startScan(listener) {
      offSighting?.();
      offSighting = ble.onSighting(listener);
      ble.scanStart();
    },
    stopScan() {
      offSighting?.();
      offSighting = null;
      ble.scanStop();
    },
    startAdvertise: (uuid) => ble.advertiseStart(uuid),
    stopAdvertise: () => ble.advertiseStop(),
  };
}
