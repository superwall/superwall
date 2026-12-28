import { describe, expect, it } from "vitest";
import { deviceById, deviceVariablesFor } from "../../src/lib/devices";
import {
  applePayOn,
  hostStateFor,
  previewDevice,
  studioDefaults,
  withApplePayOverride,
} from "../../src/lib/host";
import { sheetFor } from "../../src/lib/purchaseSheet";
import type { StudioSurface } from "../../src/lib/surfaces";

const surface: StudioSurface = {
  kind: "paywall",
  id: "plus",
  routes: [],
  locales: ["en", "es"],
  products: { monthly: "pro_999_month" },
};

const state = (over: Parameters<typeof hostStateFor>[0]) => hostStateFor(over);

const defaults = studioDefaults();

const preset = (id: string) => deviceVariablesFor(deviceById(id), false);

const inputs = (over: Partial<Parameters<typeof hostStateFor>[0]> = {}) => ({
  surface,
  defaults,
  samples: {},
  theme: "light" as const,
  edited: {},
  ...over,
});

describe("hostStateFor", () => {
  it("names the paywall a surface stands in for, falling back to its id", () => {
    expect(state(inputs())).toMatchObject({ paywallId: "0", paywallIdentifier: "plus" });
    expect(
      state(inputs({ surface: { ...surface, paywallId: "208540", paywallIdentifier: "plus_up" } })),
    ).toMatchObject({ paywallId: "208540", paywallIdentifier: "plus_up" });
  });

  it("tells the paywall which interface style the studio is showing", () => {
    expect(state(inputs()).device).toMatchObject({ interfaceStyle: "Light" });
    expect(state(inputs({ theme: "dark" })).device).toMatchObject({ interfaceStyle: "Dark" });
  });

  it("switches the locale the device reports, language code included", () => {
    expect(state(inputs({ locale: "es-MX" })).device).toMatchObject({
      deviceLocale: "es-MX",
      deviceLanguageCode: "es",
    });
  });

  it("prices a slot from the samples, and leaves it priceless where it cannot", () => {
    const priced = state(
      inputs({ samples: { products: { pro_999_month: { price: "$9.99" } } } }),
    ).products;
    expect(priced[0]).toMatchObject({ reference: "monthly", productId: "pro_999_month" });
    expect(priced[0]?.variables).toMatchObject({ price: "$9.99" });

    // No sample means no price. Inventing one would render a confident number
    // for a product the studio could not read from the store.
    const unpriced = state(inputs()).products[0];
    expect(unpriced).toMatchObject({ reference: "monthly", productId: "pro_999_month" });
    expect(unpriced?.variables).toEqual({});
  });

  describe("a custom store product", () => {
    const sold = (samples: Parameters<typeof hostStateFor>[0]["samples"]) =>
      state(inputs({ samples })).products[0];

    it("gets the custom store id a device reports, and keeps its price", () => {
      const product = sold({
        products: { pro_999_month: { price: "$9.99" } },
        catalog: { pro_999_month: { stores: ["custom"] } },
      });

      expect(product).toEqual({
        reference: "monthly",
        productId: "custom|pro_999_month",
        variables: { price: "$9.99" },
      });
      expect(
        sheetFor(product?.productId ?? "", {
          platform: "iOS",
          web: false,
          place: { where: "app", teleported: false },
        }),
      ).toBe("external");
    });

    it.each([
      ["an app store sells it too", { pro_999_month: { stores: ["app-store", "custom"] } }],
      ["another store sells it", { pro_999_month: { stores: ["stripe"] } }],
      ["its stores are empty", { pro_999_month: { stores: [] } }],
      ["its stores are unknown", { pro_999_month: { name: "Pro" } }],
      ["the catalog has no such product", {}],
      ["there is no catalog", undefined],
    ] as const)("keeps the id from config.ts when %s", (_, catalog) => {
      expect(sold({ catalog })?.productId).toBe("pro_999_month");
    });

    it("reads only the catalog's own entries", () => {
      const products = state(
        inputs({
          surface: { ...surface, products: { odd: "constructor" } },
          samples: { catalog: {} },
        }),
      ).products;

      expect(products[0]?.productId).toBe("constructor");
    });
  });

  it("lets an edited variable win over the sample it came from", () => {
    const edited = state(
      inputs({
        samples: { device: { platform: "iOS" } },
        edited: { device: { platform: "Android" }, products: { monthly: { price: "free" } } },
      }),
    );

    expect(edited.device).toMatchObject({ platform: "Android" });
    expect(edited.products[0]?.variables).toMatchObject({ price: "free" });
  });

  it("layers what the paywall wrote over the samples and under an edit", () => {
    const user = state(
      inputs({
        samples: { user: { firstName: "Ada", plan: "free" } },
        written: { plan: "pro", onboarding_focus: "sleep" },
        edited: { user: { onboarding_focus: "focus" } },
      }),
    ).user;

    expect(user).toMatchObject({ firstName: "Ada", plan: "pro", onboarding_focus: "focus" });
  });

  it("carries the frame's own device properties over the defaults", () => {
    expect(state(inputs({ frame: { deviceModel: "iPad14,1" } })).device).toMatchObject({
      deviceModel: "iPad14,1",
    });
  });

  describe("a picked preset", () => {
    const simulator = {
      platform: "iOS",
      deviceModel: "arm64",
      simulatorModel: "iPhone18,1",
      interfaceType: "iphone",
      isMac: false,
      safeAreaInsets: { top: 62, right: 0, bottom: 34, left: 0 },
      appVersion: "4.2.0",
    };

    it("reports its own model over a simulator sample, so iPhone SE reads as home-button", () => {
      for (const where of ["defaults", "sourceSamples", "samples"] as const) {
        const sampled = { ...defaults, device: { ...defaults.device, ...simulator } };
        const device = state(
          inputs({
            ...(where === "samples" ? { samples: { device: simulator } } : { [where]: sampled }),
            frame: preset("iphone-se"),
          }),
        ).device;

        expect(device).toMatchObject({ deviceModel: "iPhone14,6", appVersion: "4.2.0" });
        expect(device).not.toHaveProperty("simulatorModel");
        expect(device).not.toHaveProperty("safeAreaInsets");
        expect(device).not.toHaveProperty("isMac");
      }
    });

    it("follows each preset as the device changes", () => {
      const pick = (id: string) =>
        state(inputs({ samples: { device: simulator }, frame: preset(id) })).device;

      expect(pick("pixel-10")).toMatchObject({ platform: "Android", deviceModel: "Pixel 10" });
      expect(pick("pixel-10")).not.toHaveProperty("simulatorModel");
      expect(pick("ipad-mini")).toMatchObject({ deviceModel: "iPad14,1", interfaceType: "ipad" });
      expect(pick("iphone-se")).not.toHaveProperty("interfaceType");
    });

    it("keeps a preset's own safe area and drops a sampled one", () => {
      const duo = deviceById("iphone-duo-open");
      const frame = preset("iphone-duo-open");

      expect(duo.safeArea?.portrait).toBeDefined();
      expect(state(inputs({ samples: { device: simulator }, frame })).device).toMatchObject({
        safeAreaInsets: duo.safeArea?.portrait,
      });
    });

    it("leaves the sampled device whole in responsive mode", () => {
      expect(state(inputs({ samples: { device: simulator } })).device).toMatchObject(simulator);
    });

    it("still loses to a simulator model typed into the Variables panel", () => {
      expect(
        state(
          inputs({
            samples: { device: simulator },
            frame: preset("iphone-se"),
            edited: { device: { simulatorModel: "iPhone17,1" } },
          }),
        ).device,
      ).toMatchObject({ deviceModel: "iPhone14,6", simulatorModel: "iPhone17,1" });
    });
  });

  it("never hands the paywall a public API key, so a Stripe purchase asks the studio", () => {
    expect(defaults.device).toHaveProperty("publicApiKey");
    expect(state(inputs()).device).not.toHaveProperty("publicApiKey");
    expect(
      state(inputs({ samples: { device: { publicApiKey: "pk_live_app" } } })).device,
    ).not.toHaveProperty("publicApiKey");
    expect(
      state(inputs({ edited: { device: { publicApiKey: "pk_typed_in" } } })).device,
    ).not.toHaveProperty("publicApiKey");
  });

  it("never reports a real device's local resources, so useLocalResource shows its fallback", () => {
    const ids = { localResourceIds: "10k-users,icon,logo" };

    expect(state(inputs({ samples: { device: ids } })).device).not.toHaveProperty(
      "localResourceIds",
    );
    expect(
      state(inputs({ sourceSamples: { ...defaults, device: ids } })).device,
    ).not.toHaveProperty("localResourceIds");
    expect(state(inputs({ edited: { device: ids } })).device).not.toHaveProperty(
      "localResourceIds",
    );
    expect(previewDevice({ platform: "iOS", ...ids })).toEqual({ platform: "iOS" });
  });
});

describe("device.isApplePayAvailable", () => {
  const sampled = { device: { isApplePayAvailable: true } };

  it("is on for iOS and off for Android while unset, as the pay sheet picker reads it", () => {
    const off = { device: { isApplePayAvailable: false } };
    expect(
      state(inputs({ samples: off, sourceSamples: { ...defaults, ...off } })).device,
    ).toMatchObject({ isApplePayAvailable: true });
    expect(state(inputs({ samples: off, frame: { platform: "Android" } })).device).toMatchObject({
      isApplePayAvailable: false,
    });
  });

  it.each([
    ["iOS", undefined, true],
    ["Android", undefined, false],
    ["iOS", false, false],
    ["Android", true, true],
    ["iOS", "yes", true],
  ])("reads %s with %s edited as %s", (platform, edited, on) => {
    expect(applePayOn(platform, edited)).toBe(on);
  });

  it.each([true, false])("forwards an edited %s over a sampled true", (value) => {
    expect(
      state(inputs({ samples: sampled, edited: { device: { isApplePayAvailable: value } } }))
        .device,
    ).toMatchObject({ isApplePayAvailable: value });
  });

  it("ignores an edited value that is not a boolean", () => {
    expect(
      state(inputs({ samples: sampled, edited: { device: { isApplePayAvailable: "yes" } } }))
        .device,
    ).toMatchObject({ isApplePayAvailable: true });
  });
});

describe("withApplePayOverride on a web preview of an Android device", () => {
  it("defaults from the device's own platform, not the web one", () => {
    expect(
      withApplePayOverride({ platform: "web" }, undefined, "Android").isApplePayAvailable,
    ).toBe(false);
    expect(withApplePayOverride({ platform: "web" }, undefined).isApplePayAvailable).toBe(true);
  });
});
