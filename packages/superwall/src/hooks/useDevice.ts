import * as React from "react";
import type { SuperwallDeviceVariables } from "@superwall/runtime";
import {
  cutoutOf,
  landscapeQueryOf,
  modelOf,
  platformOf,
  type DeviceCutout,
  type DevicePlatform,
} from "../device";
import { currentBrowser, type SuperwallBrowser } from "../browser";
import { hostOf, type SuperwallHost } from "../host";
import { useMediaQuery } from "./useMediaQuery";
import { useSuperwallSnapshot } from "./useSuperwallSnapshot";

export type UseDeviceResult = SuperwallDeviceVariables & {
  /**
   * Live orientation, derived in the page rather than reported by the host.
   * On an iPhone it is `"landscape"` only when the paywall is wider than tall
   * and at least 500px wide, so a short drawer or modal on a portrait phone
   * reads `"portrait"`. Elsewhere it follows the viewport's aspect ratio.
   */
  orientation: "portrait" | "landscape";
  /**
   * The host SDK's platform, normalized: `"ios"` (also an iPad app on a Mac),
   * `"android"`, `"web"` for the Web SDK, or `undefined` for a host that has
   * not said (the studio, a plain page). Known from the first render. Branch on
   * this, not on the raw `platform` string, whose casing is the host's.
   */
  hostPlatform: DevicePlatform | undefined;
  /**
   * What is showing this paywall: `"ios-sdk"` and `"android-sdk"` for an app
   * (the native SDKs, and Flutter or React Native on top of them), `"web-sdk"`
   * for the Web SDK on a merchant's page, `"web-paywall"` for Superwall's
   * hosted web paywall page, `"web-teleport"` for the page an app teleported to,
   * `"studio"` for a preview, and `"browser"` for anything else. Known from
   * the first render. Where `hostPlatform` says which platform the user is
   * on, this says which surface, so a paywall can tell the Web SDK from the
   * hosted page.
   */
  host: SuperwallHost;
  /**
   * The browser showing the page, read from its user agent so known from the
   * first render: an app's own in-app browser (`"instagram"`, `"facebook"`,
   * `"tiktok"`, `"snapchat"`, `"pinterest"`, `"linkedin"`, `"twitter"`,
   * `"wechat"`, `"line"`), such as a link opened from an Instagram ad, or a
   * regular one (`"safari"`, `"chrome"`, `"firefox"`, `"edge"`, `"samsung"`,
   * `"opera"`). `undefined` inside an app's own paywall (the native SDKs) or
   * for a browser it does not recognize.
   */
  browser: SuperwallBrowser | undefined;
  /**
   * What the screen's top edge holds on an iPhone: `"island"`, `"notch"`,
   * `"none"`, or `"strip"` for iPhone Duo, whose camera strip sits on the right
   * when closed or landscape and on top when open in portrait. `undefined` off
   * iPhone. Lay out with the `--sw-safe-area-inset-*` variables rather than
   * this; use it only for a design choice the insets cannot make.
   */
  cutout: DeviceCutout | undefined;
};

/** The host's device variables (platform, locale, osVersion, …) plus live `orientation`, `hostPlatform`, `host` and `browser`. */
export const useDevice = (): UseDeviceResult => {
  const { device } = useSuperwallSnapshot();
  const landscape = useMediaQuery(landscapeQueryOf(device));

  return React.useMemo(
    () => ({
      ...device,
      orientation: landscape ? "landscape" : "portrait",
      hostPlatform: platformOf(device),
      host: hostOf(),
      browser: currentBrowser(),
      cutout: cutoutOf(modelOf(device)),
    }),
    [device, landscape],
  );
};
export type { DeviceCutout, DevicePlatform } from "../device";
export type { SuperwallHost } from "../host";
export type { SuperwallBrowser, SuperwallInAppBrowser } from "../browser";
