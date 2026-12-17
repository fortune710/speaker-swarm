const SCAN = "android.permission.BLUETOOTH_SCAN";
const LEGACY = [
  "android.permission.BLUETOOTH",
  "android.permission.BLUETOOTH_ADMIN",
  "android.permission.ACCESS_FINE_LOCATION",
];

/**
 * Android 12+ delivers BLE scan results without location only if BLUETOOTH_SCAN is flagged
 * neverForLocation. Android 10 and 11 still need the legacy Bluetooth and location permissions.
 */
function applyBlePermissions(androidManifest) {
  const m = androidManifest.manifest;
  const perms = (m["uses-permission"] = m["uses-permission"] ?? []);
  const find = (name) => perms.find((p) => p.$ && p.$["android:name"] === name);
  const scan = find(SCAN) ?? (perms.push({ $: { "android:name": SCAN } }), find(SCAN));
  scan.$["android:usesPermissionFlags"] = "neverForLocation";
  for (const name of LEGACY) {
    const p = find(name) ?? (perms.push({ $: { "android:name": name } }), find(name));
    p.$["android:maxSdkVersion"] = "30";
  }
  return androidManifest;
}

module.exports = { applyBlePermissions };
