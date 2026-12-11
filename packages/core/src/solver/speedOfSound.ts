/** Speed of sound (m/s) from air temperature in °C. Default 20 °C → ~343.2 m/s. */
export function speedOfSoundMs(temperatureC = 20): number {
  return 331.3 + 0.606 * temperatureC;
}

/** Convert one-way acoustic delay (ms) to distance (m). */
export function delayMsToMeters(delayMs: number, temperatureC = 20): number {
  return (delayMs / 1000) * speedOfSoundMs(temperatureC);
}

/** Convert distance (m) to one-way acoustic delay (ms). */
export function metersToDelayMs(meters: number, temperatureC = 20): number {
  return (meters / speedOfSoundMs(temperatureC)) * 1000;
}
