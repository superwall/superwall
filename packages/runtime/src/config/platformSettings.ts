import type {
  SuperwallConfig,
  SuperwallPlatformSettingValues,
  SuperwallResolvedConfig,
} from "./index";
import { SUPERWALL_PLATFORMS, type SuperwallPlatform } from "./platforms";

export type SuperwallPlatformSettingKey = keyof SuperwallPlatformSettingValues;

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
] as const satisfies readonly SuperwallPlatformSettingKey[];

/**
 * One value per platform, like a product slot's store ids:
 * `{ ios: false, android: true }`. A platform left out gets the setting's
 * default.
 */
export type SuperwallPlatformValues<T, TWeb = T> = {
  ios?: T;
  android?: T;
  web?: TWeb;
};

/** One value for every platform, or one per platform. See `SuperwallPlatformValues`. */
export type SuperwallPerPlatform<T> = T | SuperwallPlatformValues<T>;

const isPlatformKey = (key: string): key is SuperwallPlatform =>
  SUPERWALL_PLATFORMS.some((platform) => platform === key);

export const isPlatformValues = (
  value: unknown,
): value is Partial<Record<SuperwallPlatform, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every(isPlatformKey);
};

export const valueFor = (value: unknown, platform: SuperwallPlatform | undefined): unknown => {
  if (!isPlatformValues(value)) return value;
  return platform === undefined ? undefined : value[platform];
};

export const hasPlatformSettings = (config: SuperwallConfig | undefined): boolean =>
  PLATFORM_SETTING_KEYS.some((key) => isPlatformValues(config?.[key]));

export const configFor = (
  config: SuperwallConfig | undefined,
  platform?: SuperwallPlatform,
): SuperwallResolvedConfig | undefined => {
  if (config === undefined || !hasPlatformSettings(config)) {
    return config as SuperwallResolvedConfig | undefined;
  }
  const resolved: Record<string, unknown> = { ...config };
  for (const key of PLATFORM_SETTING_KEYS) {
    if (!isPlatformValues(config[key])) continue;
    const value = valueFor(config[key], platform);
    if (value === undefined) delete resolved[key];
    else resolved[key] = value;
  }
  return resolved as SuperwallResolvedConfig;
};
