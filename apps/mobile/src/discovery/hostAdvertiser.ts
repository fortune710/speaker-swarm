import { advertUuid } from "./ble";
import type { BleRadio } from "./types";

/** Start advertising this room to nearby phones; returns the function that stops it. */
export function createHostAdvertiser(radio: BleRadio, code: string): () => void {
  radio.startAdvertise(advertUuid(code));
  return () => radio.stopAdvertise();
}
