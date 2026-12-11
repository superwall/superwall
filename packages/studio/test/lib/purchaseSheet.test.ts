import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  checkoutFor,
  createPurchaseSheetStore,
  sheetFor,
  usePurchaseSheets,
  type PurchaseSheetContext,
} from "../../src/lib/purchaseSheet";
import { createTeleportTracker, IN_APP, type PreviewPlace } from "../../src/lib/teleport";

const STRIPE = "stripe|test:price_1Pro";
const BARE_STRIPE = "live:price_1Pro";
const CUSTOM = "custom|pro_annual";
const STORE = "pro_5999_year";
const SAFARI: PreviewPlace = { where: "browser", teleported: true, route: "plan" };

const on = (overrides: Partial<PurchaseSheetContext>): PurchaseSheetContext => ({
  platform: "iOS",
  web: false,
  place: IN_APP,
  ...overrides,
});

const product = (productId: string, reference = "annual") => ({
  reference,
  productId,
  variables: {},
});

describe("checkoutFor", () => {
  it("pays with Apple Pay on a teleport page unless the paywall asks for Stripe's sheet", () => {
    expect(checkoutFor(STRIPE, on({ place: SAFARI }))).toBe("applePay");
    expect(checkoutFor(STRIPE, on({ place: SAFARI, checkout: "applePay" }))).toBe("applePay");
    expect(checkoutFor(STRIPE, on({ place: SAFARI, checkout: "external" }))).toBe("applePay");
    expect(checkoutFor(STRIPE, on({ place: SAFARI, checkout: "sheet" }))).toBe("embedded");
  });

  it("shows Apple Pay on a web surface only when the paywall pays with Apple Pay", () => {
    expect(checkoutFor(BARE_STRIPE, on({ web: true, checkout: "applePay" }))).toBe("applePay");
    expect(checkoutFor(STRIPE, on({ web: true, checkout: "sheet" }))).toBe("embedded");
    expect(checkoutFor(STRIPE, on({ web: true }))).toBe("embedded");
  });

  it("falls back to Stripe's sheet when Apple Pay is switched off in the variables", () => {
    expect(
      checkoutFor(STRIPE, on({ place: SAFARI, checkout: "applePay", applePayOff: true })),
    ).toBe("embedded");
    expect(checkoutFor(STRIPE, on({ web: true, checkout: "applePay", applePayOff: true }))).toBe(
      "embedded",
    );
    expect(
      checkoutFor(STRIPE, on({ place: SAFARI, checkout: "applePay", applePayOff: false })),
    ).toBe("applePay");
  });

  it("sends a Stripe purchase in an iOS app to Stripe's hosted checkout in Safari", () => {
    expect(checkoutFor(STRIPE, on({}))).toBe("hosted");
    expect(checkoutFor(STRIPE, on({ checkout: "applePay" }))).toBe("hosted");
    expect(checkoutFor(STRIPE, on({ checkout: "sheet", applePayOff: true }))).toBe("hosted");
  });

  it("shows Stripe's sheet for a Stripe purchase on Android", () => {
    expect(checkoutFor(STRIPE, on({ platform: "Android" }))).toBe("embedded");
    expect(checkoutFor(STRIPE, on({ platform: "Android", web: true, checkout: "applePay" }))).toBe(
      "embedded",
    );
    expect(checkoutFor(STRIPE, on({ platform: "Android", place: SAFARI }))).toBe("embedded");
  });

  it("shows the store's own sheet for a store product, by the device's platform", () => {
    expect(checkoutFor(STORE, on({}))).toBe("appStore");
    expect(checkoutFor(STORE, on({ place: SAFARI }))).toBe("appStore");
    expect(checkoutFor(STORE, on({ platform: "Android" }))).toBe("playStore");
  });

  it("shows the custom store sheet for a custom store product, wherever it is bought", () => {
    expect(checkoutFor(CUSTOM, on({}))).toBe("customStore");
    expect(checkoutFor(CUSTOM, on({ place: SAFARI, checkout: "applePay" }))).toBe("customStore");
    expect(checkoutFor(CUSTOM, on({ platform: "Android" }))).toBe("customStore");
  });

  it("reads a product that only looks like a Stripe price as a store product", () => {
    expect(checkoutFor("price_1Pro", on({ place: SAFARI, checkout: "applePay" }))).toBe("appStore");
    expect(checkoutFor("custom|", on({}))).toBe("appStore");
  });
});

describe("sheetFor", () => {
  it("pays with Apple Pay on a teleport page unless the paywall asks for a toast", () => {
    expect(sheetFor(STRIPE, on({ place: SAFARI }))).toBe("applePay");
    expect(sheetFor(STRIPE, on({ place: SAFARI, checkout: "applePay" }))).toBe("applePay");
    expect(sheetFor(STRIPE, on({ place: SAFARI, checkout: "external" }))).toBe("applePay");
    expect(sheetFor(STRIPE, on({ place: SAFARI, checkout: "sheet" }))).toBe("external");
  });

  it("shows Apple Pay on a web surface only when the paywall pays with Apple Pay", () => {
    expect(sheetFor(BARE_STRIPE, on({ web: true, checkout: "applePay" }))).toBe("applePay");
    expect(sheetFor(STRIPE, on({ web: true, checkout: "sheet" }))).toBe("external");
    expect(sheetFor(STRIPE, on({ web: true }))).toBe("external");
  });

  it("falls back to a toast when Apple Pay is switched off in the variables", () => {
    expect(sheetFor(STRIPE, on({ place: SAFARI, checkout: "applePay", applePayOff: true }))).toBe(
      "external",
    );
    expect(sheetFor(STRIPE, on({ web: true, checkout: "applePay", applePayOff: true }))).toBe(
      "external",
    );
    expect(sheetFor(STRIPE, on({ place: SAFARI, checkout: "applePay", applePayOff: false }))).toBe(
      "applePay",
    );
  });

  it("sends a Stripe purchase in an iOS app to Stripe's hosted checkout in Safari", () => {
    expect(sheetFor(STRIPE, on({}))).toBe("external");
    expect(sheetFor(STRIPE, on({ checkout: "applePay" }))).toBe("external");
    expect(sheetFor(STRIPE, on({ checkout: "sheet", applePayOff: true }))).toBe("external");
  });

  it("shows a toast for a Stripe purchase on Android", () => {
    expect(sheetFor(STRIPE, on({ platform: "Android" }))).toBe("external");
    expect(sheetFor(STRIPE, on({ platform: "Android", web: true, checkout: "applePay" }))).toBe(
      "external",
    );
    expect(sheetFor(STRIPE, on({ platform: "Android", place: SAFARI }))).toBe("external");
  });

  it("shows the store's own sheet for a store product, by the device's platform", () => {
    expect(sheetFor(STORE, on({}))).toBe("appStore");
    expect(sheetFor(STORE, on({ place: SAFARI }))).toBe("appStore");
    expect(sheetFor(STORE, on({ platform: "Android" }))).toBe("playStore");
  });

  it("leaves a custom store product to the toast, wherever it is bought", () => {
    expect(sheetFor(CUSTOM, on({}))).toBe("external");
    expect(sheetFor(CUSTOM, on({ place: SAFARI, checkout: "applePay" }))).toBe("external");
    expect(sheetFor(CUSTOM, on({ platform: "Android" }))).toBe("external");
  });

  it("reads a product that only looks like a Stripe price as a store product", () => {
    expect(sheetFor("price_1Pro", on({ place: SAFARI, checkout: "applePay" }))).toBe("appStore");
    expect(sheetFor("custom|", on({}))).toBe("appStore");
  });
});

describe("createPurchaseSheetStore", () => {
  it("carries the app's name and icon onto the sheet", () => {
    const store = createPurchaseSheetStore(() =>
      on({ appName: "Acme", appIcon: "https://cdn.test/acme.png" }),
    );
    void store.open(product(STORE));
    expect(store.getSnapshot()).toMatchObject({
      appName: "Acme",
      appIcon: "https://cdn.test/acme.png",
    });
    store.settle("abandoned");
  });

  it("opens a sheet for the product and answers the purchase with how it settles", async () => {
    const store = createPurchaseSheetStore(() => on({ platform: "Android" }));
    const listener = vi.fn();
    store.subscribe(listener);

    const outcome = store.open(product(STORE));
    expect(store.getSnapshot()).toMatchObject({
      id: 1,
      kind: "playStore",
      platform: "Android",
      product: { reference: "annual" },
    });
    expect(listener).toHaveBeenCalledTimes(1);

    store.settle("completed");
    await expect(outcome).resolves.toBe("completed");
    expect(store.getSnapshot()).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("reads the context when the sheet opens, not when the store is made", () => {
    let context = on({});
    const store = createPurchaseSheetStore(() => context);
    context = on({ place: SAFARI, checkout: "applePay" });
    void store.open(product(STRIPE));
    expect(store.getSnapshot()?.kind).toBe("applePay");
  });

  it("abandons the open sheet when another purchase opens one", async () => {
    const store = createPurchaseSheetStore();
    const first = store.open(product(STORE));
    const second = store.open(product(STORE, "monthly"));
    await expect(first).resolves.toBe("abandoned");
    expect(store.getSnapshot()).toMatchObject({ id: 2, product: { reference: "monthly" } });
    store.settle("failed");
    await expect(second).resolves.toBe("failed");
  });

  it("abandons the open sheet on reset, and ignores a settle with nothing open", async () => {
    const store = createPurchaseSheetStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.settle("completed");
    store.reset();
    expect(listener).not.toHaveBeenCalled();

    const outcome = store.open(product(STORE));
    store.reset();
    await expect(outcome).resolves.toBe("abandoned");
    expect(store.getSnapshot()).toBeUndefined();
  });

  it("remembers a completed purchase until the shopper taps OK on its alert", async () => {
    const store = createPurchaseSheetStore(() => on({ platform: "Android" }));
    const listener = vi.fn();
    store.subscribe(listener);
    store.acknowledge();
    expect(listener).not.toHaveBeenCalled();

    const outcome = store.open(product(STORE));
    const sheet = store.getSnapshot();
    store.settle("completed");
    await expect(outcome).resolves.toBe("completed");
    expect(store.getPurchased()).toBe(sheet);

    listener.mockClear();
    store.acknowledge();
    expect(store.getPurchased()).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("leaves an App Store purchase to its own sheet, which ends in the alert", async () => {
    const store = createPurchaseSheetStore();
    const outcome = store.open(product(STORE));
    store.settle("completed");
    await expect(outcome).resolves.toBe("completed");
    expect(store.getPurchased()).toBeUndefined();
  });

  it("shows no app alert for a purchase made in Safari or on a web surface", async () => {
    for (const context of [on({ place: SAFARI }), on({ web: true, checkout: "applePay" })]) {
      const store = createPurchaseSheetStore(() => context);
      const outcome = store.open(product(STRIPE));
      expect(store.getSnapshot()?.inBrowser).toBe(true);
      store.settle("completed");
      await expect(outcome).resolves.toBe("completed");
      expect(store.getPurchased()).toBeUndefined();
    }
  });

  it("holds a teleported purchase's alert until the shopper is back in the app", async () => {
    let place: PreviewPlace = SAFARI;
    const store = createPurchaseSheetStore(() => on({ place }));
    const listener = vi.fn();
    store.subscribe(listener);
    const outcome = store.open(product(STRIPE));
    expect(store.getSnapshot()?.teleported).toBe(true);
    store.settle("completed");
    await expect(outcome).resolves.toBe("completed");
    expect(store.getPurchased()).toBeUndefined();

    listener.mockClear();
    store.placeChanged(SAFARI);
    expect(listener).not.toHaveBeenCalled();
    place = IN_APP;
    store.placeChanged(IN_APP);
    expect(store.getPurchased()?.teleported).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    store.placeChanged(IN_APP);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("abandons a teleported purchase still open when the shopper returns to the app", async () => {
    let place: PreviewPlace = SAFARI;
    const store = createPurchaseSheetStore(() => on({ place }));
    const outcome = store.open(product(STRIPE));
    expect(store.getSnapshot()?.teleported).toBe(true);
    place = IN_APP;
    store.placeChanged(IN_APP);
    await expect(outcome).resolves.toBe("abandoned");
    expect(store.getSnapshot()).toBeUndefined();
    expect(store.getPurchased()).toBeUndefined();
  });

  it("asks Safari's Open prompt, named for the app, until it is answered or the shopper leaves", () => {
    const store = createPurchaseSheetStore(() => on({ place: SAFARI, appName: "Headless SW" }));
    const listener = vi.fn();
    store.subscribe(listener);
    store.answerPrompt();
    expect(listener).not.toHaveBeenCalled();

    store.askToOpenApp();
    expect(store.getPrompt()).toEqual({ id: 1, appName: "Headless SW" });
    store.answerPrompt();
    expect(store.getPrompt()).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);

    store.askToOpenApp();
    store.placeChanged(IN_APP);
    expect(store.getPrompt()).toBeUndefined();
    store.askToOpenApp();
    store.reset();
    expect(store.getPrompt()).toBeUndefined();
  });

  it("asks without a name when the studio has none", () => {
    const store = createPurchaseSheetStore(() => on({ place: SAFARI }));
    store.askToOpenApp();
    expect(store.getPrompt()).toEqual({ id: 1 });
  });

  it("drops a held teleport alert on reset or the next purchase", () => {
    const store = createPurchaseSheetStore(() => on({ place: SAFARI }));
    void store.open(product(STRIPE));
    store.settle("completed");
    store.reset();
    store.placeChanged(IN_APP);
    expect(store.getPurchased()).toBeUndefined();

    void store.open(product(STRIPE));
    store.settle("completed");
    void store.open(product(STRIPE));
    store.placeChanged(IN_APP);
    expect(store.getPurchased()).toBeUndefined();
  });

  it("warns at open when the Stripe payment domains are not set up", () => {
    const store = createPurchaseSheetStore(() =>
      on({ place: SAFARI, paymentDomains: { unreachable: "404" } }),
    );
    void store.open(product(STRIPE));
    expect(store.getWarnings()).toEqual([expect.stringMatching(/Couldn't check/)]);
    void store.open(product(STORE));
    expect(store.getWarnings()).toEqual([]);
    void store.open(product(STRIPE));
    expect(store.getWarnings()).toEqual([]);
  });

  it("warns again once the payment domain setting changes", () => {
    let domains: { unreachable: string } = { unreachable: "404" };
    const store = createPurchaseSheetStore(() => on({ place: SAFARI, paymentDomains: domains }));
    void store.open(product(STRIPE));
    expect(store.getWarnings()).toHaveLength(1);
    void store.open(product(STRIPE));
    expect(store.getWarnings()).toEqual([]);
    domains = { unreachable: "404" };
    void store.open(product(STRIPE));
    expect(store.getWarnings()).toEqual([]);
    domains = { unreachable: "500" };
    void store.open(product(STRIPE));
    expect(store.getWarnings()).toHaveLength(1);
  });

  it("warns once on a teleport when the app's settings can't bring Safari back to it", () => {
    for (const [link, text] of [
      ["none", /no universal link or URL scheme/],
      ["scheme", /only a URL scheme/],
    ] as const) {
      const store = createPurchaseSheetStore(() => on({ place: SAFARI, appReturnLink: link }));
      void store.open(product(STRIPE));
      expect(store.getWarnings()).toEqual([expect.stringMatching(text)]);
      void store.open(product(STRIPE));
      expect(store.getWarnings()).toEqual([]);
    }
    const universal = createPurchaseSheetStore(() =>
      on({ place: SAFARI, appReturnLink: "universal" }),
    );
    void universal.open(product(STRIPE));
    expect(universal.getWarnings()).toEqual([]);
    const web = createPurchaseSheetStore(() =>
      on({ web: true, checkout: "applePay", appReturnLink: "none" }),
    );
    void web.open(product(STRIPE));
    expect(web.getWarnings()).toEqual([]);
  });

  it("opens no sheet for a Stripe purchase in an iOS app, but still warns about it", () => {
    const store = createPurchaseSheetStore(() =>
      on({ paymentDomains: { stripe: "not_configured" } }),
    );
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.open(product(STRIPE))).toBeUndefined();
    expect(store.getSnapshot()).toBeUndefined();
    expect(store.getWarnings()).toEqual([expect.stringMatching(/no Stripe keys/)]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("remembers no purchase that was abandoned or failed", () => {
    const store = createPurchaseSheetStore();
    void store.open(product(STORE));
    store.settle("abandoned");
    void store.open(product(STORE));
    store.settle("failed");
    expect(store.getPurchased()).toBeUndefined();
  });

  it("forgets a completed purchase on reset or on the next purchase", () => {
    const store = createPurchaseSheetStore(() => on({ platform: "Android" }));
    const listener = vi.fn();
    store.subscribe(listener);
    void store.open(product(STORE));
    store.settle("completed");
    listener.mockClear();
    store.reset();
    expect(store.getPurchased()).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(1);

    void store.open(product(STORE));
    store.settle("completed");
    void store.open(product(STORE));
    expect(store.getPurchased()).toBeUndefined();
    expect(store.getSnapshot()?.kind).toBe("playStore");
  });

  it("stops telling a listener once it unsubscribes", () => {
    const store = createPurchaseSheetStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    void store.open(product(STORE));
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("usePurchaseSheets", () => {
  const ios = { platform: "iOS", web: false, checkout: "applePay" } as const;

  it("keeps one store, reads where the tracker is at open, and abandons on a reset key change", async () => {
    const tracker = createTeleportTracker();
    const { result, rerender } = renderHook(
      ({ resetKey }) => usePurchaseSheets(resetKey, tracker, ios),
      { initialProps: { resetKey: "a#0" } },
    );
    const store = result.current;
    let outcome: Promise<string> | undefined;
    act(() => {
      outcome = store.open(product(STORE));
    });
    expect(store.getSnapshot()?.kind).toBe("appStore");

    rerender({ resetKey: "a#1" });
    expect(result.current).toBe(store);
    await expect(outcome).resolves.toBe("abandoned");

    tracker.feed({ event_name: "open_url_external", url: "http://x/", teleport: true });
    act(() => {
      void store.open(product(STRIPE));
    });
    expect(store.getSnapshot()?.kind).toBe("applePay");
  });

  it("shows a teleported purchase's alert when the tracker returns to the app", () => {
    const tracker = createTeleportTracker();
    const { result } = renderHook(() => usePurchaseSheets("a", tracker, ios));
    tracker.feed({ event_name: "open_url_external", url: "http://x/", teleport: true });
    act(() => {
      void result.current.open(product(STRIPE));
      result.current.settle("completed");
    });
    expect(result.current.getPurchased()).toBeUndefined();
    act(() => {
      tracker.feed({ event_name: "close" });
    });
    expect(result.current.getPurchased()?.kind).toBe("applePay");
  });

  it("follows the context it is given on each render", () => {
    const tracker = createTeleportTracker();
    const { result, rerender } = renderHook(
      ({ platform }) => usePurchaseSheets("a", tracker, { ...ios, platform }),
      { initialProps: { platform: "iOS" as "iOS" | "Android" } },
    );
    rerender({ platform: "Android" });
    void result.current.open(product(STORE));
    expect(result.current.getSnapshot()?.kind).toBe("playStore");
  });

  it("abandons an open sheet when it unmounts", async () => {
    const { result, unmount } = renderHook(() =>
      usePurchaseSheets("a", createTeleportTracker(), ios),
    );
    const outcome = result.current.open(product(STORE));
    unmount();
    await expect(outcome).resolves.toBe("abandoned");
  });
});
