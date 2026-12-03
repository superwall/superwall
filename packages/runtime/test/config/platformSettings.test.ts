import { describe, expect, it } from "vitest";
import { configFor, hasPlatformSettings, type SuperwallConfig } from "../../src/config";

const config: SuperwallConfig = {
  scrollEnabled: false,
  presentation: { style: "drawer" },
  postPurchase: "redeem",
  ios: { introductoryOfferEligibility: "eligible", postPurchase: "stay" },
  android: { scrollEnabled: true, presentation: { style: "fullscreen" } },
};

describe("configFor", () => {
  it("replaces each field the platform names, whole", () => {
    expect(configFor(config, "android")).toMatchObject({
      scrollEnabled: true,
      presentation: { style: "fullscreen" },
      postPurchase: "redeem",
    });
    expect(configFor(config, "ios")).toMatchObject({
      scrollEnabled: false,
      presentation: { style: "drawer" },
      introductoryOfferEligibility: "eligible",
      postPurchase: "stay",
    });
  });

  it("returns the config itself when the platform is unknown or sets nothing", () => {
    expect(configFor(config)).toBe(config);
    expect(configFor(config, "web")).toBe(config);
    expect(configFor(undefined, "ios")).toBeUndefined();
  });

  it("skips fields a platform leaves undefined", () => {
    expect(
      configFor({ scrollEnabled: false, android: { scrollEnabled: undefined } }, "android"),
    ).toMatchObject({ scrollEnabled: false });
  });

  it("ignores keys that are not platform settings", () => {
    const loose = { products: { annual: "a" }, android: { products: { annual: "b" } } };
    expect(configFor(loose as SuperwallConfig, "android")?.products).toEqual({ annual: "a" });
  });
});

describe("hasPlatformSettings", () => {
  it("is true only when a platform block is set", () => {
    expect(hasPlatformSettings(config)).toBe(true);
    expect(hasPlatformSettings({ web: {} })).toBe(true);
    expect(hasPlatformSettings({ scrollEnabled: false })).toBe(false);
    expect(hasPlatformSettings(undefined)).toBe(false);
  });
});
