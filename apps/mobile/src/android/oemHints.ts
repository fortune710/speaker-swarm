export interface OemHint {
  vendor: string;
  /** Vendor page on dontkillmyapp.com explaining its background limits. */
  url: string;
  /** Where to switch off the aggressive battery handling. Menu names vary by Android/OEM version. */
  steps: string[];
}

const GENERIC: OemHint = {
  vendor: "Android",
  url: "https://dontkillmyapp.com/",
  steps: ["Open Settings → Apps → Swarm Speaker → Battery and choose Unrestricted."],
};

const HINTS: Record<string, OemHint> = {
  samsung: {
    vendor: "Samsung",
    url: "https://dontkillmyapp.com/samsung",
    steps: [
      "Open Settings → Battery → Background usage limits.",
      "Remove Swarm Speaker from Sleeping apps and Deep sleeping apps, and add it to Never sleeping apps.",
    ],
  },
  xiaomi: {
    vendor: "Xiaomi",
    url: "https://dontkillmyapp.com/xiaomi",
    steps: [
      "Open Settings → Apps → Manage apps → Swarm Speaker → Battery saver and choose No restrictions.",
      "Turn on Autostart for Swarm Speaker.",
    ],
  },
  oppo: {
    vendor: "Oppo",
    url: "https://dontkillmyapp.com/oppo",
    steps: [
      "Open Settings → Battery → More battery settings (or App battery management) → Swarm Speaker.",
      "Allow background activity and auto-launch.",
    ],
  },
  oneplus: {
    vendor: "OnePlus",
    url: "https://dontkillmyapp.com/oneplus",
    steps: [
      "Open Settings → Battery → Battery optimization → Swarm Speaker and choose Don't optimize.",
      "Allow background activity under Advanced optimization.",
    ],
  },
  huawei: {
    vendor: "Huawei",
    url: "https://dontkillmyapp.com/huawei",
    steps: [
      "Open Settings → Battery → App launch → Swarm Speaker and switch to Manage manually.",
      "Turn on Auto-launch, Secondary launch and Run in background.",
    ],
  },
  vivo: {
    vendor: "Vivo",
    url: "https://dontkillmyapp.com/vivo",
    steps: [
      "Open Settings → Battery → Background power consumption management → Swarm Speaker.",
      "Choose Allow high background power consumption.",
    ],
  },
};

// Brands that ship the same battery manager as a parent vendor.
const ALIASES: Record<string, string> = {
  redmi: "xiaomi",
  poco: "xiaomi",
  realme: "oppo",
  honor: "huawei",
  iqoo: "vivo",
};

/** Battery-saver guidance for a device's manufacturer (`Device.manufacturer`). */
export function oemHintFor(manufacturer: string | null | undefined): OemHint {
  const key = (manufacturer ?? "").trim().toLowerCase();
  return HINTS[ALIASES[key] ?? key] ?? GENERIC;
}
