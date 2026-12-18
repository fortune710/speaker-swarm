export interface ReadinessCheck {
  id: string;
  title: string;
  pass: boolean;
  detail: string;
}

interface AppJson {
  expo: {
    ios?: { infoPlist?: Record<string, unknown> };
    android?: { permissions?: string[] };
    plugins?: unknown[];
  };
}

/** Why each Android permission is declared. A permission not listed here must not ship silently. */
export const ANDROID_PERMISSION_REASONS: Record<string, string> = {
  "android.permission.CAMERA": "Scan the host's QR code to join.",
  "android.permission.RECORD_AUDIO": "Microphone only during calibration, to hear the chirps.",
  "android.permission.POST_NOTIFICATIONS": "Foreground-service notification so playback survives a locked screen.",
  "android.permission.MODIFY_AUDIO_SETTINGS": "Route and level control for playback.",
  "android.permission.WAKE_LOCK": "Keep the clock and drift loop running with the screen off.",
  "android.permission.BLUETOOTH_SCAN": "Find nearby rooms (BLE), not locations.",
  "android.permission.BLUETOOTH_ADVERTISE": "Let a host be found by nearby phones.",
  "android.permission.CHANGE_WIFI_MULTICAST_STATE": "mDNS discovery of LAN rooms.",
  "android.permission.ACCESS_WIFI_STATE": "Discover and join LAN rooms.",
  "android.permission.NEARBY_WIFI_DEVICES": "LAN room discovery on Android 13+.",
};

const plugin = (a: AppJson, name: string): Record<string, unknown> | undefined => {
  const p = a.expo.plugins?.find((x) => Array.isArray(x) && x[0] === name) as [string, Record<string, unknown>] | undefined;
  return p?.[1];
};

export function checkStoreReadiness(app: AppJson): ReadinessCheck[] {
  const plist = app.expo.ios?.infoPlist ?? {};
  const audio = plugin(app, "expo-audio") ?? {};
  const mic = String(audio.microphonePermission ?? "");
  const declared = app.expo.android?.permissions ?? [];
  const unjustified = declared.filter((p) => !(p in ANDROID_PERMISSION_REASONS));
  const has = (k: string) => typeof plist[k] === "string" && (plist[k] as string).length > 20;

  return [
    {
      id: "mic-copy",
      title: "Microphone text says it is used only during calibration",
      pass: /calibration/i.test(mic) && /only/i.test(mic),
      detail: mic || "missing",
    },
    {
      id: "no-bg-recording",
      title: "Background recording is off",
      pass: audio.enableBackgroundRecording === false,
      detail: `enableBackgroundRecording = ${String(audio.enableBackgroundRecording)}`,
    },
    {
      id: "bg-playback",
      title: "Background playback is on (justified: locked-screen sync playback)",
      pass: audio.enableBackgroundPlayback === true,
      detail: `enableBackgroundPlayback = ${String(audio.enableBackgroundPlayback)}`,
    },
    { id: "ios-bluetooth", title: "iOS Bluetooth usage text present", pass: has("NSBluetoothAlwaysUsageDescription"), detail: "NSBluetoothAlwaysUsageDescription" },
    { id: "ios-local-network", title: "iOS local network usage text present", pass: has("NSLocalNetworkUsageDescription"), detail: "NSLocalNetworkUsageDescription" },
    {
      id: "ios-apple-music",
      title: "iOS Apple Music text says the track stays on the phone",
      pass: /never sent|stays on your phone/i.test(String(plist.NSAppleMusicUsageDescription ?? "")),
      detail: "NSAppleMusicUsageDescription",
    },
    {
      id: "ios-bonjour",
      title: "iOS Bonjour service declared",
      pass: Array.isArray(plist.NSBonjourServices) && (plist.NSBonjourServices as string[]).includes("_swarmspeaker._tcp"),
      detail: "NSBonjourServices",
    },
    {
      id: "android-permissions",
      title: "Every Android permission has a written justification",
      pass: unjustified.length === 0,
      detail: unjustified.length === 0 ? `${declared.length} permissions` : `no justification for: ${unjustified.join(", ")}`,
    },
  ];
}

export function renderChecklist(checks: ReadinessCheck[]): string {
  return checks.map((c) => `- [${c.pass ? "x" : " "}] ${c.title} (${c.detail})`).join("\n");
}
