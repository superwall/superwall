import { describe, expect, it } from "vitest";
import {
  configFor,
  hasPlatformSettings,
  isPlatformSetting,
  isPlatformValues,
  valueFor,
  type SuperwallConfig,
} from "../../src/config";

const config: SuperwallConfig = {
  scrollEnabled: { ios: false, android: true },
  presentation: { android: { style: "modal" } },
  postPurchase: { ios: "stay", web: "redeem" },
  background: "#101828",
  insets: { top: "none" },
};

describe("configFor", () => {
  it("picks each per-platform value for the platform and keeps the rest", () => {
    expect(configFor(config, "android")).toEqual({
      scrollEnabled: true,
      presentation: { style: "modal" },
      background: "#101828",
      insets: { top: "none" },
    });
    expect(configFor(config, "ios")).toEqual({
      scrollEnabled: false,
      postPurchase: "stay",
      background: "#101828",
      insets: { top: "none" },
    });
    expect(configFor(config, "web")).toMatchObject({ postPurchase: "redeem" });
  });

  it("leaves a per-platform value out, so its default applies, when no platform is known", () => {
    expect(configFor(config)).toEqual({ background: "#101828", insets: { top: "none" } });
  });

  it("returns a config without per-platform values itself", () => {
    const plain: SuperwallConfig = { scrollEnabled: false, presentation: { style: "drawer" } };
    expect(configFor(plain, "android")).toBe(plain);
    expect(configFor(undefined, "ios")).toBeUndefined();
  });

  it("never reads per-platform values on fields that are not settings", () => {
    const loose = { products: { annual: { ios: "a", android: "b" } } };
    expect(configFor(loose as SuperwallConfig, "android")?.products).toEqual(loose.products);
  });
});

describe("an empty per-platform object", () => {
  it("falls back to the default on every platform for a setting whose own value is never an object", () => {
    const empty = { scrollEnabled: {}, featureGating: {}, allowedHosts: {} } as SuperwallConfig;
    expect(hasPlatformSettings(empty)).toBe(true);
    expect(configFor(empty, "android")).toEqual({});
    expect(configFor(empty, "ios")).toEqual({});
    expect(configFor(empty)).toEqual({});
  });

  it("stays the setting's own value when that value can be an object", () => {
    const own: SuperwallConfig = {
      presentation: {},
      background: "#fff",
      insets: {},
      notifications: {},
    };
    expect(hasPlatformSettings(own)).toBe(false);
    expect(configFor(own, "android")).toBe(own);
    expect(configFor({ ...own, scrollEnabled: {} } as SuperwallConfig, "ios")).toEqual(own);
  });

  it("keeps per-edge insets and light/dark backgrounds as their own values", () => {
    const own: SuperwallConfig = {
      insets: { top: "none" },
      background: { light: "#fff", dark: "#000" },
      presentation: { style: "drawer", drawer: { height: 50 } },
    };
    expect(configFor(own, "android")).toBe(own);
  });
});

describe("isPlatformSetting", () => {
  it("reads an empty object as per-platform only on settings that are never objects", () => {
    expect(isPlatformSetting("scrollEnabled", {})).toBe(true);
    expect(isPlatformSetting("presentation", {})).toBe(false);
    expect(isPlatformSetting("insets", {})).toBe(false);
    expect(isPlatformSetting("presentation", { ios: { style: "modal" } })).toBe(true);
    expect(isPlatformSetting("scrollEnabled", false)).toBe(false);
  });
});

describe("isPlatformValues", () => {
  it("is true only for an object keyed by platforms alone", () => {
    expect(isPlatformValues({ ios: false })).toBe(true);
    expect(isPlatformValues({ ios: 1, android: 2, web: 3 })).toBe(true);
    expect(isPlatformValues({})).toBe(false);
    expect(isPlatformValues({ ios: 1, style: "modal" })).toBe(false);
    expect(isPlatformValues({ light: "#fff" })).toBe(false);
    expect(isPlatformValues(["ios"])).toBe(false);
    expect(isPlatformValues(null)).toBe(false);
    expect(isPlatformValues("ios")).toBe(false);
  });
});

describe("valueFor", () => {
  it("returns a plain value for every platform and a per-platform value for one", () => {
    expect(valueFor(false, "android")).toBe(false);
    expect(valueFor({ ios: false }, "ios")).toBe(false);
    expect(valueFor({ ios: false }, "android")).toBeUndefined();
    expect(valueFor({ ios: false }, undefined)).toBeUndefined();
  });
});

describe("hasPlatformSettings", () => {
  it("is true only when a setting holds per-platform values", () => {
    expect(hasPlatformSettings(config)).toBe(true);
    expect(hasPlatformSettings({ scrollEnabled: false, background: { light: "#fff" } })).toBe(
      false,
    );
    expect(hasPlatformSettings(undefined)).toBe(false);
  });
});
