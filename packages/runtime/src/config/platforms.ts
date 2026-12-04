export const SUPERWALL_PLATFORMS = ["ios", "android", "web"] as const;

export type SuperwallPlatform = (typeof SUPERWALL_PLATFORMS)[number];

export const normalizePlatform = (value: string | undefined): SuperwallPlatform | undefined => {
  const normalized = (value ?? "").toLowerCase();
  return SUPERWALL_PLATFORMS.find((platform) => platform === normalized);
};

const DEVICE_PLATFORM_ALIASES: Readonly<Record<string, SuperwallPlatform>> = { macos: "ios" };

const devicePlatformOf = (value: unknown): SuperwallPlatform | undefined => {
  if (typeof value !== "string") return undefined;
  const normalized = value.toLowerCase();
  return DEVICE_PLATFORM_ALIASES[normalized] ?? normalizePlatform(normalized);
};

const announcedPlatform = (): SuperwallPlatform | undefined => {
  if (typeof window === "undefined") return undefined;
  return devicePlatformOf(new URLSearchParams(window.location.search).get("platform"));
};

export const platformOfDevice = (device: {
  readonly platform?: unknown;
}): SuperwallPlatform | undefined => devicePlatformOf(device.platform) ?? announcedPlatform();
