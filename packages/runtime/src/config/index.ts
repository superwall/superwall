import type { SuperwallAllowedHostsConfig } from "./allowedHosts";
import type { SuperwallBackgroundConfig } from "./background";
import type { SuperwallCheckoutConfig } from "./checkout";
import type { SuperwallInsetsConfig } from "./insets";
import type { SuperwallLocalizationConfig } from "./localization";
import type { SuperwallNotificationsConfig } from "./notifications";
import type { SuperwallPresentationConfig } from "./presentation";
import type { SuperwallPostPurchase } from "./postPurchase";
import type { SuperwallProductSlotInput } from "./products";
import type {
  SuperwallNativePlatformSettings,
  SuperwallWebPlatformSettings,
} from "./platformSettings";
import type { SuperwallTeleportConfig } from "./teleport";

export type SuperwallIntroductoryOfferEligibility = "automatic" | "eligible" | "ineligible";

/**
 * A paywall's contract: product slots, presentation, gating, notifications,
 * and localization. The session reads it at render time and the build reads
 * it at push time.
 */
export type SuperwallConfig<
  TLocale extends string = string,
  TStripeReference extends string = string,
> = {
  /** Product slots this paywall renders, keyed by reference. Default: none. */
  products?: Record<string, SuperwallProductSlotInput>;

  /**
   * How a purchase completes on the web. Default: omitted, native-only —
   * nothing about checkout is bundled unless this asks for it.
   */
  checkout?: SuperwallCheckoutConfig<TStripeReference>;

  /**
   * How the native SDK presents the paywall: style and drawer/popup
   * geometry. Default: `{ style: "fullscreen" }`.
   */
  presentation?: SuperwallPresentationConfig;

  /**
   * Background color painted behind the paywall while it loads and as the web
   * document background. String shorthand = light mode; `{ light, dark }` adds
   * a dark-mode color. Default: the platform default.
   */
  background?: SuperwallBackgroundConfig;

  /**
   * What every page is padded with: `"safe-area"` (the device's safe area,
   * floored per platform and presentation), `"none"`, pixels, a CSS length,
   * or one value per edge. Chrome that sits over the bars on purpose reads
   * `--sw-safe-area-inset-*` instead. Default: `"safe-area"`.
   */
  insets?: SuperwallInsetsConfig;

  /**
   * Whether the feature behind the placement is gated on a purchase.
   * Default: `"nonGated"`.
   */
  featureGating?: "gated" | "nonGated";

  /** Forward game controller input to the paywall. Default: `false`. */
  gameControllerEnabled?: boolean;

  /**
   * Whether the webview scrolls. On Android `false` also blocks scroll areas
   * inside the page; set it per platform with `android: { scrollEnabled: true }`.
   * Default: `true`.
   */
  scrollEnabled?: boolean;

  /** Cache the paywall on device for instant presentation. Default: `true`. */
  onDeviceCacheEnabled?: boolean;

  /**
   * How the SDK decides introductory-offer (trial) eligibility for this
   * paywall's products: `"automatic"` asks the store, `"eligible"` and
   * `"ineligible"` force the answer — useful to preview or ship the one
   * variant regardless of the shopper's history. Default: `"automatic"`.
   */
  introductoryOfferEligibility?: SuperwallIntroductoryOfferEligibility;

  /**
   * What happens once a purchase completes: `"dismiss"` (default), `"stay"`
   * to keep the paywall in control, and on the web also `"redeem"` or
   * `{ redirect: url }`. See `SuperwallPostPurchase`. A `purchase()` call can
   * override it per button.
   */
  postPurchase?: SuperwallPostPurchase;

  /**
   * Local notifications the paywall schedules (e.g. trial reminders).
   * Default: none.
   */
  notifications?: SuperwallNotificationsConfig;

  /**
   * Message catalogs and the fallback locale for `t()`. Default:
   * `{ defaultLocale: "en" }`; file-based catalogs need no config.
   */
  localization?: SuperwallLocalizationConfig<TLocale>;

  /**
   * Continue the flow on the web when it is shown in an iOS app, and sell
   * Stripe products there: `true` for every default, or the options to
   * change. Default: off, every route runs in the app. See
   * `SuperwallTeleportOptions`.
   */
  teleport?: SuperwallTeleportConfig<TStripeReference>;

  /**
   * Hosts this surface may reach over the network, as bare hostnames —
   * `["api.example.com"]`. Superwall and Stripe are always reachable;
   * everything else is refused by the browser until it is named here.
   * Default: none. See `SuperwallAllowedHostsConfig`.
   */
  allowedHosts?: SuperwallAllowedHostsConfig;

  /**
   * Settings that differ on iOS: each field set here replaces the same field
   * above in the iOS build and on iOS devices, like Expo's `ios` key.
   * Default: none, every platform uses the fields above.
   */
  ios?: SuperwallNativePlatformSettings;

  /**
   * Settings that differ on Android: each field set here replaces the same
   * field above in the Android build and on Android devices. Default: none.
   */
  android?: SuperwallNativePlatformSettings;

  /**
   * Settings that differ on the web: each field set here replaces the same
   * field above in the web build and in a browser. Default: none.
   */
  web?: SuperwallWebPlatformSettings;
};

export {
  allowedHostsOf,
  LOOPBACK_HOST,
  MAX_ALLOWED_HOSTS,
  type ResolvedAllowedHosts,
  type SuperwallAllowedHostsConfig,
} from "./allowedHosts";
export {
  backgroundOf,
  type ResolvedBackground,
  type SuperwallBackgroundConfig,
} from "./background";
export {
  checkoutManagedPaymentsOf,
  checkoutModeOf,
  checkoutPrefetchOf,
  checkoutPrepaidCardsOf,
  type SuperwallCheckoutConfig,
  type SuperwallCheckoutMode,
  type SuperwallManagedPaymentsOverride,
  type SuperwallPrepaidCards,
} from "./checkout";
export {
  INSET_EDGES,
  insetsOf,
  type InsetEdge,
  type ResolvedInsets,
  type SuperwallInsetSide,
  type SuperwallInsetsConfig,
} from "./insets";
export type { SuperwallLocalizationConfig, SuperwallMessages } from "./localization";
export type {
  SuperwallNotificationsConfig,
  SuperwallTrialReminderConfig,
  SuperwallTrialReminderContext,
  SuperwallTrialReminderNotification,
  SuperwallTrialReminderStaticConfig,
} from "./notifications";
export {
  normalizePlatform,
  platformOfDevice,
  SUPERWALL_PLATFORMS,
  type SuperwallPlatform,
} from "./platforms";
export { dismissesOnPurchase, type SuperwallPostPurchase } from "./postPurchase";
export type { SuperwallPresentationConfig, SuperwallPresentationStyle } from "./presentation";
export {
  configFor,
  hasPlatformSettings,
  PLATFORM_SETTING_KEYS,
  type SuperwallNativePlatformSettings,
  type SuperwallPlatformSettings,
  type SuperwallWebPlatformSettings,
} from "./platformSettings";
export {
  teleportOf,
  type ResolvedTeleport,
  type SuperwallTeleportConfig,
  type SuperwallTeleportOptions,
} from "./teleport";
export {
  billingPlanFor,
  isPlatformProductIds,
  productIdFor,
  productIdsOf,
  SUPERWALL_BILLING_PLANS,
  type SuperwallBillingPlan,
  type SuperwallPlatformProductIds,
  type SuperwallProductSlot,
  type SuperwallProductSlotInput,
} from "./products";
