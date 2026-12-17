/** Runtime permissions the BLE radio needs, by platform and OS version. */
export function blePermissionsFor(os: string, version: number): string[] {
  if (os !== "android") return []; // iOS prompts on first use
  if (version >= 31) return ["android.permission.BLUETOOTH_SCAN", "android.permission.BLUETOOTH_ADVERTISE"];
  if (version >= 29) return ["android.permission.ACCESS_FINE_LOCATION"]; // scan results need location before Android 12
  return [];
}
