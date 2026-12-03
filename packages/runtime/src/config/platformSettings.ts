import type { SuperwallConfig } from "./index";
import { SUPERWALL_PLATFORMS, type SuperwallPlatform } from "./platforms";

export const PLATFORM_SETTING_KEYS = [
  "presentation",
  "background",
  "insets",
  "featureGating",
  "gameControllerEnabled",
  "scrollEnabled",
  "onDeviceCacheEnabled",
  "introductoryOfferEligibility",
  "postPurchase",
  "notifications",
  "allowedHosts",
] as const;

type PlatformSettingKey = (typeof PLATFORM_SETTING_KEYS)[number];

/**
 * Settings one platform replaces, each whole: a field set here wins over the
 * same field at the top of the config on that platform only.
 */
export type SuperwallPlatformSettings = Pick<
  SuperwallConfig,
  Exclude<PlatformSettingKey, "postPurchase">
>;

/** Settings for the iOS or Android build. See `SuperwallPlatformSettings`. */
export type SuperwallNativePlatformSettings = SuperwallPlatformSettings & {
  /** What happens once a purchase completes in the app. */
  postPurchase?: "dismiss" | "stay";
};

/** Settings for the web build. See `SuperwallPlatformSettings`. */
export type SuperwallWebPlatformSettings = SuperwallPlatformSettings & {
  /** What happens once a purchase completes on the web. */
  postPurchase?: SuperwallConfig["postPurchase"];
};

export const hasPlatformSettings = (config: SuperwallConfig | undefined): boolean =>
  SUPERWALL_PLATFORMS.some((platform) => config?.[platform] !== undefined);

export const configFor = <TConfig extends SuperwallConfig>(
  config: TConfig | undefined,
  platform?: SuperwallPlatform,
): TConfig | undefined => {
  if (config === undefined || platform === undefined) return config;
  const settings: Partial<Record<PlatformSettingKey, unknown>> | undefined = config[platform];
  if (settings === undefined) return config;
  const picked = Object.fromEntries(
    PLATFORM_SETTING_KEYS.filter((key) => settings[key] !== undefined).map((key) => [
      key,
      settings[key],
    ]),
  );
  return { ...config, ...picked };
};
