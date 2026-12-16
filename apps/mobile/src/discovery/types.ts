export type BleRadioState = "poweredOn" | "poweredOff" | "unauthorized" | "unsupported" | "unknown";

export interface BleSighting {
  /** The advertised 128-bit service UUID, in any case. */
  uuid: string;
  rssi: number;
}

/** The phone's Bluetooth LE radio, as the discovery code needs it (native module or a fake). */
export interface BleRadio {
  getState(): Promise<BleRadioState>;
  /** Ask for scan/advertise permission where the OS needs a runtime prompt; true when allowed. */
  requestPermission(): Promise<boolean>;
  startScan(listener: (sighting: BleSighting) => void): void;
  stopScan(): void;
  startAdvertise(serviceUuid: string): void;
  stopAdvertise(): void;
}
