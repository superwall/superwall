import type { SuperwallPlatform } from "./platforms";

/**
 * Whether the webview scrolls: one value for every platform, or one per
 * platform. A platform the map does not name gets the default, `true`.
 */
export type SuperwallScrollEnabledConfig = boolean | Partial<Record<SuperwallPlatform, boolean>>;

export const scrollEnabledFor = (
  input: SuperwallScrollEnabledConfig | undefined,
  platform?: SuperwallPlatform,
): boolean => {
  if (typeof input === "boolean") return input;
  if (typeof input !== "object" || input === null || platform === undefined) return true;
  return input[platform] ?? true;
};
