import type { BleRadio, BleRadioState, BleSighting } from "../discovery/types";

export interface FakeBleRadio extends BleRadio {
  scanning: boolean;
  advertising: string | null;
  scanStarts: number;
  permissionRequests: number;
  setState(s: BleRadioState): void;
  setPermission(granted: boolean): void;
  /** Test hook: the radio hears an advertisement. */
  sight(uuid: string, rssi: number): void;
}

export function createFakeBleRadio(): FakeBleRadio {
  let state: BleRadioState = "poweredOn";
  let granted = true;
  let listener: ((s: BleSighting) => void) | null = null;
  const radio: FakeBleRadio = {
    scanning: false,
    advertising: null,
    scanStarts: 0,
    permissionRequests: 0,
    setState: (s) => void (state = s),
    setPermission: (g) => void (granted = g),
    sight: (uuid, rssi) => listener?.({ uuid, rssi }),
    async getState() {
      return state;
    },
    async requestPermission() {
      radio.permissionRequests++;
      return granted;
    },
    startScan(l) {
      radio.scanning = true;
      radio.scanStarts++;
      listener = l;
    },
    stopScan() {
      radio.scanning = false;
      listener = null;
    },
    startAdvertise(uuid) {
      radio.advertising = uuid;
    },
    stopAdvertise() {
      radio.advertising = null;
    },
  };
  return radio;
}
