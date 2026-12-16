import { afterEach, describe, expect, it, vi } from "vitest";
import type { SuperwallCheckoutConfig } from "@superwall/runtime";
import { checkoutDiagnostics } from "../../src/checkout/diagnostics";
import { RETURN_KEY_PREFIX } from "../../src/checkout/customStore";
import { checkoutEvents, purchaseEventsFor } from "../../src/checkout/events";
import { isLoading } from "../../src/checkout/loading";
import { pageNavigation } from "../../src/checkout/teleport/page";
import {
  applePayFor,
  elementsFor,
  autoPrefetchTargets,
  clearWebFailure,
  lastWebFailure,
  subscribeWebFailure,
  sessionsFor,
  contextFor,
  openEmbeddedSheet,
  openHostedCheckout,
  prefetchSession,
  purchaseCustomStoreOnWeb,
  purchaseOnWeb,
  refreshAttribution,
  reportCompletedCheckout,
  SHEET_FAILURE_LOOKUP_TIMEOUT,
  reprefetch,
  resolutionOf,
  watchCompletedCheckouts,
  type PaywallSession,
} from "../../src/checkout/flow";
import type {
  ElementsCheckoutSession,
  EmbeddedCheckoutSession,
  RedirectCheckoutSession,
} from "../../src/checkout/types";

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

const stripeProduct = (reference: string, index: number) => ({
  reference,
  productId: `test:price_${index}:no-trial`,
  variables: {},
  source: "sdk" as const,
});

type SessionOverrides = {
  checkout?: SuperwallCheckoutConfig;
  teleport?: import("@superwall/runtime").SuperwallTeleportConfig;
  postPurchase?: import("@superwall/runtime").SuperwallPostPurchase;
  sdkVersionPadded?: string;
  platform?: string;
  publicApiKey?: string;
  references?: string[];
  store?: string[];
  paywall?: { id: string; identifier: string };
  experiment?: { experimentId: string; variantId: string };
  eventName?: unknown;
};

const fakeSession = ({
  checkout,
  teleport,
  postPurchase,
  sdkVersionPadded,
  platform,
  publicApiKey = "pk_test",
  references = ["primary", "secondary"],
  store = [],
  paywall,
  experiment,
  eventName,
}: SessionOverrides = {}) => {
  const products = [
    ...references.map((reference, index) => stripeProduct(reference, index + 1)),
    ...store.map((reference) => ({
      reference,
      productId: "pro_999_month",
      variables: {},
      source: "sdk" as const,
    })),
  ];
  const postMessage = vi.fn();
  const session: PaywallSession = {
    getSnapshot: () =>
      ({
        device: {
          publicApiKey,
          ...(sdkVersionPadded ? { sdkVersionPadded } : {}),
          ...(platform ? { platform } : {}),
        },
        user: {},
        params: eventName === undefined ? {} : { event_name: eventName },
        products,
        productsByReference: Object.fromEntries(
          products.map((product) => [product.reference, product]),
        ),
        introductoryOffer: { eligible: false },
        config: { checkout, postPurchase, teleport },
        paywall,
        experiment,
      }) as never,
    postMessage,
  };
  return { session, postMessage };
};

const embedded: EmbeddedCheckoutSession = {
  directive: "embedded",
  checkoutSessionId: "sw_checkout_1",
  clientSecret: "cs_secret",
  publishableKey: "pk_test",
  checkoutContextId: "ctx_1",
  referenceName: "primary",
};

const redirect: RedirectCheckoutSession = {
  directive: "redirect",
  checkoutSessionId: "sw_checkout_2",
  checkoutUrl: "#hosted",
  checkoutContextId: "ctx_2",
  referenceName: "primary",
};

const quote: ElementsCheckoutSession = {
  directive: "elements",
  checkoutSessionId: null,
  publishableKey: "pk_test",
  checkoutContextId: "ctx_3",
  referenceName: "primary",
  subscriptionDetails: { amount: 1999, currency: "usd", interval: "month", intervalCount: 1 },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sessionsFor", () => {
  it("keeps one controller per session and drops its sessions when a code is refused", () => {
    const { session } = fakeSession({ checkout: "sheet" });
    const controller = sessionsFor(session);
    expect(sessionsFor(session)).toBe(controller);

    const invalidated = vi.fn();
    const stop = checkoutEvents.subscribe("SESSION_INVALIDATED", invalidated);
    const warm = vi.spyOn(controller, "prefetch").mockResolvedValue(null);
    controller.discounts.apply("SAVE5", { code: "SAVE5", promotionCodeId: "p", couponId: "c" }, []);
    controller.discounts.drop("SAVE5");
    stop();

    expect(invalidated).toHaveBeenCalledWith({ reason: "discount code dropped" });
    expect(warm).toHaveBeenCalledWith(
      expect.objectContaining({ referenceName: "primary", mode: "sheet" }),
    );
  });
});

describe("applePayFor", () => {
  it("keeps one wallet per paywall", () => {
    const { session } = fakeSession();
    const wallet = applePayFor(session);
    expect(applePayFor(session)).toBe(wallet);
    expect(applePayFor(fakeSession().session)).not.toBe(wallet);
  });

  it("reports no key at all when the host sent none", async () => {
    const { session } = fakeSession({ publicApiKey: "" });
    const controller = applePayFor(session);
    await controller.prepare(quote);
    expect(controller.availability("primary")).toEqual({
      status: "unavailable",
      reason: "missing_public_api_key",
    });
  });
});

describe("contextFor", () => {
  it("carries the paywall, variant and placement when the SDK sent them", () => {
    const { session } = fakeSession({
      paywall: { id: "1", identifier: "pw_1" },
      experiment: { experimentId: "e", variantId: "v_1" },
      eventName: "campaign_trigger",
    });
    expect(contextFor(session, "primary", "ctx_1")).toEqual({
      checkoutContextId: "ctx_1",
      productIdentifier: "test:price_1:no-trial",
      paywallIdentifier: "pw_1",
      experimentVariantId: "v_1",
      presentedByEventName: "campaign_trigger",
    });
  });

  it("leaves out what it does not know, including a product it cannot find", () => {
    const { session } = fakeSession({ eventName: 7 });
    expect(contextFor(session, "missing", "ctx_1")).toEqual({
      checkoutContextId: "ctx_1",
      productIdentifier: "",
      paywallIdentifier: undefined,
      experimentVariantId: undefined,
    });
  });
});

describe("autoPrefetchTargets", () => {
  it("warms nothing when prefetching is off or there is no Stripe product", () => {
    const off = fakeSession({ checkout: { mode: "sheet", prefetch: false } });
    expect(autoPrefetchTargets(off.session, "sheet")).toEqual([]);

    const storeOnly = fakeSession({ references: [], store: ["annual"] });
    expect(autoPrefetchTargets(storeOnly.session, "sheet")).toEqual([]);
  });

  it("warms the configured product, ignoring a name that is not a Stripe product here", () => {
    const configured = fakeSession({ checkout: { mode: "sheet", prefetch: "secondary" } });
    expect(autoPrefetchTargets(configured.session, "sheet")).toEqual(["secondary"]);

    const unknown = fakeSession({ checkout: { mode: "sheet", prefetch: "nope" } });
    expect(autoPrefetchTargets(unknown.session, "sheet")).toEqual(["primary"]);
  });

  it("warms every Stripe product for the wallet, preferred first and capped", () => {
    const many = fakeSession({
      checkout: { mode: "applePay", prefetch: "secondary" },
      references: Array.from({ length: 12 }, (_, index) => `p${index}`).concat("secondary"),
    });
    const targets = autoPrefetchTargets(many.session, "applePay");
    expect(targets[0]).toBe("secondary");
    expect(targets).toHaveLength(10);
  });
});

describe("reprefetch", () => {
  it("warms the hosted page too, and nothing without a public API key", () => {
    const external = fakeSession({ checkout: "external" });
    const warmExternal = vi
      .spyOn(sessionsFor(external.session), "prefetch")
      .mockResolvedValue(null);
    expect(reprefetch(external.session)).toBe(true);
    expect(warmExternal).toHaveBeenCalledWith(expect.objectContaining({ mode: "external" }));

    const keyless = fakeSession({ checkout: "sheet", publicApiKey: "" });
    const warmKeyless = vi.spyOn(sessionsFor(keyless.session), "prefetch");
    expect(reprefetch(keyless.session)).toBe(false);
    expect(warmKeyless).not.toHaveBeenCalled();
  });

  it("warms no hosted page in an app that teleports, since a tap opens the teleport instead", () => {
    const { session } = fakeSession({
      teleport: { route: "checkout" },
      platform: "iOS",
      sdkVersionPadded: "004.018.000",
    });
    const warm = vi.spyOn(sessionsFor(session), "prefetch");
    expect(reprefetch(session)).toBe(false);
    expect(warm).not.toHaveBeenCalled();
  });
});

describe("refreshAttribution", () => {
  const mutableSession = () => {
    const base = fakeSession();
    let paywall: { id: string; identifier: string } | undefined;
    let experiment: { experimentId: string; variantId: string } | undefined;
    const session: PaywallSession = {
      getSnapshot: () => ({ ...base.session.getSnapshot(), paywall, experiment }) as never,
      postMessage: base.postMessage,
    };
    return {
      session,
      open: (id: string) => {
        paywall = { id, identifier: `paywall-${id}` };
      },
      assign: (experimentId: string, variantId: string) => {
        experiment = { experimentId, variantId };
      },
    };
  };

  it("does nothing before a session was warmed", () => {
    const { session, open, assign } = mutableSession();
    const prefetch = vi.spyOn(sessionsFor(session), "prefetch");
    const invalidated = vi.fn();
    const stop = checkoutEvents.subscribe("SESSION_INVALIDATED", invalidated);

    refreshAttribution(session);
    open("295780");
    assign("207076", "711240");
    refreshAttribution(session);
    stop();

    expect(invalidated).not.toHaveBeenCalled();
    expect(prefetch).not.toHaveBeenCalled();
  });

  it("drops and re-warms sessions warmed before the paywall or experiment was known", async () => {
    const { session, open, assign } = mutableSession();
    const prefetch = vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(null);
    const invalidated = vi.fn();
    const stop = checkoutEvents.subscribe("SESSION_INVALIDATED", invalidated);

    await prefetchSession(session, "primary", "sheet");
    open("295780");
    refreshAttribution(session);
    expect(invalidated).toHaveBeenCalledWith({ reason: "paywall attribution changed" });
    expect(prefetch).toHaveBeenCalledTimes(2);

    assign("207076", "711240");
    refreshAttribution(session);
    expect(invalidated).toHaveBeenCalledTimes(2);
    expect(prefetch).toHaveBeenCalledTimes(3);
    stop();
  });

  it("drops sessions warmed for the old attribution when a prefetch runs before the refresh", async () => {
    const { session, open } = mutableSession();
    const prefetch = vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(null);
    const invalidate = vi.spyOn(sessionsFor(session), "invalidate");

    await prefetchSession(session, "primary", "sheet");
    open("295780");
    await prefetchSession(session, "primary", "sheet");
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate.mock.invocationCallOrder[0]).toBeLessThan(
      prefetch.mock.invocationCallOrder[1] ?? 0,
    );

    const calls = prefetch.mock.calls.length;
    refreshAttribution(session);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledTimes(calls);
  });

  it("drops sessions warmed for the old attribution when a purchase is tapped before the refresh", async () => {
    const { session, open } = mutableSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(null);
    const invalidate = vi.spyOn(sessionsFor(session), "invalidate");
    const begin = vi.spyOn(sessionsFor(session), "begin").mockRejectedValue(new Error("stop"));

    await prefetchSession(session, "primary", "sheet");
    open("295780");
    await purchaseOnWeb(session, "primary", "sheet").catch(() => undefined);

    expect(invalidate).toHaveBeenCalled();
    expect(invalidate.mock.invocationCallOrder[0]).toBeLessThan(
      begin.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("leaves sessions alone while the attribution is unchanged", async () => {
    const { session, open, assign } = mutableSession();
    open("295780");
    assign("207076", "711240");
    const prefetch = vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(null);
    const invalidated = vi.fn();
    const stop = checkoutEvents.subscribe("SESSION_INVALIDATED", invalidated);

    await prefetchSession(session, "primary", "sheet");
    refreshAttribution(session);
    refreshAttribution(session);
    stop();

    expect(invalidated).not.toHaveBeenCalled();
    expect(prefetch).toHaveBeenCalledTimes(1);
  });

  it("invalidates once when nothing can be warmed again", async () => {
    const { session, open } = mutableSession();
    const sessions = sessionsFor(session);
    const prefetch = vi.spyOn(sessions, "prefetch").mockResolvedValue(null);
    vi.spyOn(sessions, "isStripeProduct").mockReturnValue(false);
    const invalidated = vi.fn();
    const stop = checkoutEvents.subscribe("SESSION_INVALIDATED", invalidated);

    await prefetchSession(session, "primary", "sheet");
    open("295780");
    refreshAttribution(session);
    refreshAttribution(session);
    stop();

    expect(invalidated).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledTimes(1);
  });
});

describe("prefetchSession", () => {
  it("says nothing to the host when the warm-up produced nothing", async () => {
    const { session, postMessage } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(null);
    await prefetchSession(session, "primary", "sheet");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("reports a warmed session to the host and pools an embedded one", async () => {
    const { session, postMessage } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(embedded);
    const pooled = vi.fn();
    const stop = checkoutEvents.subscribe("SESSION_PREFETCHED", pooled);

    await prefetchSession(session, "primary", "sheet");
    stop();

    expect(postMessage.mock.calls[0]?.[0]).toMatchObject({
      event_name: "stripe_checkout_prefetch",
      product_identifier: "test:price_1:no-trial",
    });
    expect(pooled).toHaveBeenCalledWith(embedded);
  });

  it("keeps an elements quote out of the sheet's pool", async () => {
    const { session } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(quote);
    const pooled = vi.fn();
    const stop = checkoutEvents.subscribe("SESSION_PREFETCHED", pooled);

    await prefetchSession(session, "primary", "sheet");
    stop();

    expect(pooled).not.toHaveBeenCalled();
  });

  it("prepares the wallet from an elements quote", async () => {
    const { session } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(quote);
    const prepare = vi.spyOn(applePayFor(session), "prepare").mockResolvedValue(undefined);

    await prefetchSession(session, "primary", "applePay");

    expect(prepare).toHaveBeenCalledWith(quote, {});
  });

  it("prepares the wallet from the same quote in elements mode, so a custom button can open it", async () => {
    const { session } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(quote);
    const form = vi.spyOn(elementsFor(session), "prepare").mockResolvedValue(undefined);
    const wallet = vi.spyOn(applePayFor(session), "prepare").mockResolvedValue(undefined);

    await prefetchSession(session, "primary", "elements");

    expect(form).toHaveBeenCalledWith(quote, {});
    expect(wallet).toHaveBeenCalledWith(quote, {});
  });

  it("keeps the form ready in elements mode when the wallet cannot be prepared", async () => {
    const { session } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(quote);
    vi.spyOn(elementsFor(session), "prepare").mockResolvedValue(undefined);
    const wallet = applePayFor(session);
    vi.spyOn(wallet, "prepare").mockRejectedValue(new Error("no wallet"));
    const markForm = vi.spyOn(elementsFor(session), "markUnavailable");

    await prefetchSession(session, "primary", "elements");

    expect(markForm).not.toHaveBeenCalled();
    expect(wallet.availability("primary")).toMatchObject({
      status: "unavailable",
      reason: "stripe_load_failed",
    });
  });

  it("marks the wallet unavailable when preparing it throws", async () => {
    const { session } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(quote);
    const wallet = applePayFor(session);
    vi.spyOn(wallet, "prepare").mockRejectedValue(new Error("stripe down"));

    await prefetchSession(session, "primary", "applePay");

    expect(wallet.availability("primary")).toEqual({
      status: "unavailable",
      reason: "stripe_load_failed",
      error: { name: "Error", message: "stripe down" },
    });
  });

  it("marks the wallet unavailable with the error when fetching the session fails", async () => {
    const { session } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const wallet = applePayFor(session);

    await expect(prefetchSession(session, "primary", "applePay")).resolves.toBeUndefined();

    expect(wallet.availability("primary")).toEqual({
      status: "unavailable",
      reason: "session_failed",
      error: { name: "TypeError", message: "Failed to fetch" },
    });
  });

  it("swallows a failed session fetch for any other mode, touching no wallet", async () => {
    const { session } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockRejectedValue(new Error("offline"));

    await expect(prefetchSession(session, "primary", "sheet")).resolves.toBeUndefined();

    expect(applePayFor(session).availability("primary")).toEqual({
      status: "unavailable",
      reason: "not_prepared",
    });
  });

  it("marks the wallet unavailable when the backend quoted a sheet instead", async () => {
    const { session } = fakeSession();
    vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(embedded);
    const wallet = applePayFor(session);

    await prefetchSession(session, "primary", "applePay");

    expect(wallet.availability("primary")).toEqual({
      status: "unavailable",
      reason: "session_unsupported",
    });
  });
});

describe("openEmbeddedSheet", () => {
  it("ignores events from another session's sheet", async () => {
    const { session, postMessage } = fakeSession();
    const other = { ...embedded, clientSecret: "cs_other" };
    const outcome = openEmbeddedSheet(embedded, { paywall: session, referenceName: "primary" });

    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("CHECKOUT_SUBMITTED", { session: other });
    checkoutEvents.dispatch("PAYMENT_SUCCESS", { session: other });
    checkoutEvents.dispatch("PAYMENT_ERROR", { error: new Error("x"), session: other });
    checkoutEvents.dispatch("PAYMENT_SUCCESS", { session: embedded });

    await expect(outcome).resolves.toEqual({ status: "completed" });
    expect(
      postMessage.mock.calls
        .map(([message]) => message.event_name)
        .filter((name) => name !== "stripe_checkout_diagnostic"),
    ).toEqual(["initiate_web_checkout", "stripe_checkout_start"]);
  });

  it("reports a failed payment to the host", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ status: "pending" }))),
    );
    const { session, postMessage } = fakeSession();
    const outcome = openEmbeddedSheet(embedded, { paywall: session, referenceName: "primary" });

    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("PAYMENT_ERROR", { error: new Error("declined"), session: embedded });
    checkoutEvents.dispatch("SHEET_CLOSE", undefined);

    await expect(outcome).resolves.toMatchObject({ status: "failed" });
    expect(postMessage.mock.calls.at(-1)?.[0].event_name).toBe("stripe_checkout_fail");
    vi.unstubAllGlobals();
  });

  describe("why a sheet payment failed", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    const failSheet = () => {
      const { session } = fakeSession();
      const outcome = openEmbeddedSheet(embedded, { paywall: session, referenceName: "primary" });
      checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
      checkoutEvents.dispatch("PAYMENT_ERROR", { error: new Error("declined"), session: embedded });
      checkoutEvents.dispatch("SHEET_CLOSE", undefined);
      return outcome;
    };

    it("reads the reason the backend reports on the checkout's status", async () => {
      const fetchMock = vi.fn(
        async (_url: string) =>
          new Response(
            JSON.stringify({
              status: "pending",
              failure: {
                code: "card_declined",
                declineCode: "insufficient_funds",
                message: "Your card has insufficient funds.",
              },
            }),
          ),
      );
      vi.stubGlobal("fetch", fetchMock);

      await expect(failSheet()).resolves.toEqual({
        status: "failed",
        failure: {
          reason: "insufficient_funds",
          store: "stripe",
          code: "card_declined",
          declineCode: "insufficient_funds",
          message: "Your card has insufficient funds.",
        },
      });
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain("checkout/status");
    });

    it("says unknown when the backend reports no reason", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ status: "pending" }))),
      );
      await expect(failSheet()).resolves.toEqual({
        status: "failed",
        failure: { reason: "unknown", store: "stripe" },
      });
    });

    it("settles a closed sheet as unknown when the lookup never answers", async () => {
      vi.useFakeTimers();
      vi.stubGlobal(
        "fetch",
        vi.fn(() => new Promise<Response>(() => undefined)),
      );
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const settled = vi.fn();
      void failSheet().then(settled);
      await vi.advanceTimersByTimeAsync(SHEET_FAILURE_LOOKUP_TIMEOUT - 1);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      vi.useRealTimers();

      expect(settled).toHaveBeenCalledWith({
        status: "failed",
        failure: { reason: "unknown", store: "stripe" },
      });
      expect(warn).toHaveBeenCalled();
    });

    it("logs a lookup that fails and says unknown, never that nothing failed", async () => {
      vi.useFakeTimers();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("offline");
        }),
      );
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const outcome = failSheet();
      await vi.runAllTimersAsync();
      vi.useRealTimers();

      await expect(outcome).resolves.toEqual({
        status: "failed",
        failure: { reason: "unknown", store: "stripe" },
      });
      expect(warn).toHaveBeenCalledWith(
        "Looking up why the checkout failed did not work:",
        expect.any(Error),
      );
    });

    it("says unknown without asking when no paywall hosts the sheet", async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const outcome = openEmbeddedSheet(embedded);
      checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
      checkoutEvents.dispatch("PAYMENT_ERROR", { error: new Error("declined"), session: embedded });
      checkoutEvents.dispatch("SHEET_CLOSE", undefined);

      await expect(outcome).resolves.toEqual({
        status: "failed",
        failure: { reason: "unknown", store: "stripe" },
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("keeps a declined sheet open for a retry, and settles completed when it is paid", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ status: "pending" }))),
    );
    const { session, postMessage } = fakeSession();
    const failures = vi.fn();
    const settled = vi.fn();
    const outcome = openEmbeddedSheet(
      embedded,
      { paywall: session, referenceName: "primary" },
      failures,
    );
    void outcome.then(settled);

    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("PAYMENT_ERROR", { error: new Error("declined"), session: embedded });
    await vi.waitFor(() =>
      expect(failures).toHaveBeenCalledWith({ reason: "unknown", store: "stripe" }),
    );
    expect(settled).not.toHaveBeenCalled();

    checkoutEvents.dispatch("PAYMENT_SUCCESS", { session: embedded });
    await expect(outcome).resolves.toEqual({ status: "completed" });
    expect(failures).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls.map(([message]) => message.event_name)).not.toContain(
      "stripe_checkout_abandon",
    );
    vi.unstubAllGlobals();
  });

  it("never calls back a failure whose lookup ends after the retry was paid", async () => {
    let answer: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );
    const { session } = fakeSession();
    const failures = vi.fn();
    const outcome = openEmbeddedSheet(
      embedded,
      { paywall: session, referenceName: "primary" },
      failures,
    );
    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("PAYMENT_ERROR", { error: new Error("declined"), session: embedded });
    checkoutEvents.dispatch("PAYMENT_SUCCESS", { session: embedded });
    await expect(outcome).resolves.toEqual({ status: "completed" });

    await vi.waitFor(() => expect(answer).toBeDefined());
    answer?.(new Response(JSON.stringify({ status: "completed" })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(failures).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("calls back each decline, even when the second comes before the first lookup ends", async () => {
    const answers: ((response: Response) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => answers.push(resolve))),
    );
    const { session } = fakeSession();
    const failures = vi.fn();
    void openEmbeddedSheet(embedded, { paywall: session, referenceName: "primary" }, failures);
    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("PAYMENT_ERROR", { error: new Error("declined"), session: embedded });
    checkoutEvents.dispatch("PAYMENT_ERROR", { error: new Error("declined"), session: embedded });
    await vi.waitFor(() => expect(answers).toHaveLength(2));

    const declined = (declineCode: string) =>
      new Response(
        JSON.stringify({
          status: "pending",
          failure: { reason: declineCode, store: "stripe", declineCode },
        }),
      );
    answers[1]?.(declined("insufficient_funds"));
    answers[0]?.(declined("expired_card"));
    await vi.waitFor(() => expect(failures).toHaveBeenCalledTimes(2));
    expect(failures.mock.calls.map(([failure]) => failure.reason).sort()).toEqual([
      "expired_card",
      "insufficient_funds",
    ]);
    checkoutEvents.dispatch("SHEET_CLOSE", undefined);
    vi.unstubAllGlobals();
  });

  it("gives up waiting for Stripe after 10 seconds, not before", async () => {
    vi.useFakeTimers();
    const settled = vi.fn();
    void openEmbeddedSheet(embedded).then(settled);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
    vi.useRealTimers();
  });

  it("ignores a close that arrives before the sheet ever opened", async () => {
    vi.useFakeTimers();
    const outcome = openEmbeddedSheet(embedded);
    checkoutEvents.dispatch("SHEET_CLOSE", undefined);
    vi.advanceTimersByTime(10_000);
    await expect(outcome).resolves.toMatchObject({ status: "failed" });
    vi.useRealTimers();
  });

  it("opens only once, however often Stripe reports it rendered", async () => {
    const opened = vi.fn();
    const stop = checkoutEvents.subscribe("SHEET_OPEN", opened);
    const outcome = openEmbeddedSheet(embedded);

    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("PAYMENT_SUCCESS", { session: embedded });
    stop();

    await expect(outcome).resolves.toEqual({ status: "completed" });
    expect(opened).toHaveBeenCalledOnce();
  });
});

const diagnosticsOf = (postMessage: ReturnType<typeof vi.fn>) =>
  postMessage.mock.calls
    .map(([message]) => message)
    .filter((message) => message.event_name === "stripe_checkout_diagnostic");

describe("Stripe checkout diagnostics for a tap", () => {
  it("times each stage from the tap, and keeps reporting a Stripe that arrives after the timeout", async () => {
    vi.useFakeTimers();
    const { session, postMessage } = fakeSession({ checkout: "sheet" });
    const late = { ...embedded, clientSecret: "cs_diagnostic_late", checkoutContextId: "ctx_late" };
    vi.spyOn(sessionsFor(session), "begin").mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(late), 1_300)),
    );

    const outcome = purchaseOnWeb(session, "primary", "sheet");
    await vi.advanceTimersByTimeAsync(1_300);
    await vi.advanceTimersByTimeAsync(2_000);
    checkoutDiagnostics.record(late.clientSecret, "stripe_js_loaded");
    await vi.advanceTimersByTimeAsync(8_000);
    await expect(outcome).resolves.toMatchObject({ status: "failed" });
    await vi.advanceTimersByTimeAsync(1_500);
    checkoutDiagnostics.record(late.clientSecret, "embedded_mounted");
    checkoutDiagnostics.record(late.clientSecret, "checkout_rendered");
    vi.useRealTimers();

    expect(diagnosticsOf(postMessage).map(({ stage, ms }) => [stage, ms])).toEqual([
      ["tap", 0],
      ["session_ready", 1_300],
      ["stripe_js_loaded", 3_300],
      ["ready_timeout", 11_300],
      ["embedded_mounted", 12_800],
      ["checkout_rendered", 12_800],
    ]);
    expect(diagnosticsOf(postMessage)[0]).toMatchObject({
      checkout_context_id: "ctx_late",
      product_identifier: "test:price_1:no-trial",
      browser: expect.any(String),
      in_app_browser: false,
    });
  });

  it("reports Stripe's error against the tapped checkout", async () => {
    const { session, postMessage } = fakeSession();
    const failing = { ...embedded, clientSecret: "cs_diagnostic_error" };
    const outcome = openEmbeddedSheet(failing, { paywall: session, referenceName: "primary" });

    const error = new Error("You cannot have multiple Embedded Checkout objects.");
    error.name = "IntegrationError";
    checkoutDiagnostics.record(failing.clientSecret, "stripe_error", error);
    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: failing.clientSecret });
    checkoutEvents.dispatch("SHEET_CLOSE", undefined);

    await expect(outcome).resolves.toEqual({ status: "abandoned" });
    expect(diagnosticsOf(postMessage).at(-1)).toMatchObject({
      stage: "stripe_error",
      error: "IntegrationError: You cannot have multiple Embedded Checkout objects.",
    });
  });

  it("sends nothing for a sheet opened without a paywall to report to", async () => {
    const track = vi.spyOn(checkoutDiagnostics, "track");
    const outcome = openEmbeddedSheet({ ...embedded, clientSecret: "cs_diagnostic_none" });
    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: "cs_diagnostic_none" });
    checkoutEvents.dispatch("SHEET_CLOSE", undefined);
    await expect(outcome).resolves.toEqual({ status: "abandoned" });
    expect(track).not.toHaveBeenCalled();
  });
});

describe("purchaseOnWeb", () => {
  it("takes the wallet's outcome when the wallet could open", async () => {
    const { session } = fakeSession({ checkout: "applePay" });
    vi.spyOn(applePayFor(session), "purchase").mockResolvedValue({ status: "abandoned" });
    const begin = vi.spyOn(sessionsFor(session), "begin");

    await expect(purchaseOnWeb(session, "primary", "applePay")).resolves.toEqual({
      status: "abandoned",
    });
    expect(begin).not.toHaveBeenCalled();
  });

  it("reuses an embedded session the wallet warm-up already produced", async () => {
    const { session } = fakeSession({ checkout: "applePay" });
    vi.spyOn(applePayFor(session), "purchase").mockResolvedValue({
      status: "unavailable",
      reason: "session_unsupported",
    });
    sessionsFor(session).cache.set("primary", embedded, "elements");
    const begin = vi.spyOn(sessionsFor(session), "begin");

    const outcome = purchaseOnWeb(session, "primary", "applePay");
    await Promise.resolve();
    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("SHEET_CLOSE", undefined);

    await expect(outcome).resolves.toEqual({ status: "abandoned" });
    expect(begin).not.toHaveBeenCalled();
  });

  it("sends a shopper to hosted checkout for a redirect directive", async () => {
    const { session } = fakeSession();
    vi.spyOn(sessionsFor(session), "begin").mockResolvedValue(redirect);
    await expect(purchaseOnWeb(session, "primary", "sheet")).resolves.toEqual({
      status: "abandoned",
    });
    expect(window.location.hash).toBe("#hosted");
  });

  it("fails on a directive it cannot act on, and on a session it cannot create", async () => {
    const { session } = fakeSession();
    const controller = sessionsFor(session);
    vi.spyOn(controller, "begin").mockResolvedValue(JSON.parse('{ "directive": "unknown" }'));
    await expect(purchaseOnWeb(session, "primary", "sheet")).resolves.toMatchObject({
      status: "failed",
    });

    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(controller, "begin").mockRejectedValue(new Error("offline"));
    await expect(purchaseOnWeb(session, "primary", "sheet")).resolves.toMatchObject({
      status: "failed",
    });
    expect(error).toHaveBeenCalledWith("Error beginning web checkout:", expect.any(Error));
  });

  it("holds the last failure per paywall, and clears it when the next purchase starts", async () => {
    const { session } = fakeSession({ checkout: "applePay" });
    const { session: other } = fakeSession({ checkout: "applePay" });
    const declined = {
      status: "failed" as const,
      failure: {
        reason: "card_declined" as const,
        store: "stripe" as const,
        code: "card_declined",
      },
    };
    const wallet = vi.spyOn(applePayFor(session), "purchase").mockResolvedValue(declined);
    const heard = vi.fn();
    const unsubscribe = subscribeWebFailure(session, heard);

    await expect(purchaseOnWeb(session, "primary", "applePay")).resolves.toEqual(declined);
    expect(lastWebFailure(session)).toEqual({
      referenceName: "primary",
      failure: declined.failure,
    });
    expect(lastWebFailure(other)).toBeUndefined();
    expect(heard).toHaveBeenCalledTimes(1);

    let resolveNext: ((outcome: { status: "completed" }) => void) | undefined;
    wallet.mockReturnValue(new Promise((resolve) => (resolveNext = resolve)));
    const next = purchaseOnWeb(session, "secondary", "applePay");
    expect(lastWebFailure(session)).toBeUndefined();
    expect(heard).toHaveBeenCalledTimes(2);
    resolveNext?.({ status: "completed" });
    await expect(next).resolves.toEqual({ status: "completed" });
    expect(lastWebFailure(session)).toBeUndefined();

    clearWebFailure(session);
    expect(heard).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("fails with an unknown reason when it cannot begin a checkout", async () => {
    const { session } = fakeSession();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(sessionsFor(session), "begin").mockRejectedValue(new Error("offline"));
    await expect(purchaseOnWeb(session, "primary", "sheet")).resolves.toEqual({
      status: "failed",
      failure: { reason: "unknown", store: "stripe" },
    });
    expect(lastWebFailure(session)?.failure.reason).toBe("unknown");
  });

  it("stamps how the purchase is paid when it starts, and where it ends up", async () => {
    const seen = (session: object) => {
      const steps: [string, string | undefined][] = [];
      const events = purchaseEventsFor(session);
      for (const step of ["start", "complete", "abandon"] as const)
        events.on(step, ({ attempt }) => steps.push([step, attempt?.checkout]));
      return steps;
    };

    const { session: wallet } = fakeSession({ checkout: "applePay" });
    vi.spyOn(applePayFor(wallet), "purchase").mockResolvedValue({ status: "completed" });
    const walletSteps = seen(wallet);
    await purchaseOnWeb(wallet, "primary", "applePay", {}, {});
    expect(walletSteps).toEqual([
      ["start", "apple_pay"],
      ["complete", "apple_pay"],
    ]);

    const { session: fallback } = fakeSession({ checkout: "applePay" });
    vi.spyOn(applePayFor(fallback), "purchase").mockResolvedValue({
      status: "unavailable",
      reason: "session_unsupported",
    });
    sessionsFor(fallback).cache.set("primary", embedded, "elements");
    const fallbackSteps = seen(fallback);
    const outcome = purchaseOnWeb(fallback, "primary", "applePay", {}, {});
    await Promise.resolve();
    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("SHEET_CLOSE", undefined);
    await outcome;
    expect(fallbackSteps).toEqual([
      ["start", "apple_pay"],
      ["abandon", "sheet"],
    ]);

    const { session: hosted } = fakeSession({ checkout: "sheet", sdkVersionPadded: "004.014.000" });
    vi.spyOn(sessionsFor(hosted), "begin").mockResolvedValue(redirect);
    const hostedSteps = seen(hosted);
    await purchaseOnWeb(hosted, "primary", "sheet", {}, {});
    expect(hostedSteps).toEqual([
      ["start", "sheet"],
      ["abandon", "hosted"],
    ]);

    const { session: external } = fakeSession({ sdkVersionPadded: "004.014.000" });
    vi.spyOn(sessionsFor(external), "begin").mockResolvedValue(redirect);
    const externalSteps = seen(external);
    await purchaseOnWeb(external, "primary", "external", {}, {});
    expect(externalSteps).toEqual([
      ["start", "hosted"],
      ["abandon", "hosted"],
    ]);
  });

  it("asks the wallet with an empty context id when nothing was warmed", async () => {
    const { session } = fakeSession({ checkout: "applePay" });
    const wallet = vi
      .spyOn(applePayFor(session), "purchase")
      .mockResolvedValue({ status: "completed" });

    await purchaseOnWeb(session, "primary", "applePay");

    expect(wallet).toHaveBeenCalledWith(
      "primary",
      expect.objectContaining({ checkoutContextId: "" }),
      expect.any(Function),
    );
  });
});

describe("a host that never sent a public API key", () => {
  it("reads it as no key rather than the string undefined", async () => {
    const session: PaywallSession = {
      getSnapshot: () => ({ device: {}, user: {}, params: {}, products: [] }) as never,
      postMessage: vi.fn(),
    };
    const controller = applePayFor(session);
    await controller.prepare(quote);
    expect(controller.availability("primary")).toEqual({
      status: "unavailable",
      reason: "missing_public_api_key",
    });
  });
});

describe("reporting a completed purchase", () => {
  const paid: EmbeddedCheckoutSession = { ...embedded, postPurchaseBehavior: "GRANT_ACCESS" };

  it("tells the SDK what completed and what the backend said to do about it", async () => {
    const { session, postMessage } = fakeSession({ sdkVersionPadded: "004.014.000" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await reportCompletedCheckout(session, paid);

    expect(postMessage).toHaveBeenCalledWith({
      event_name: "stripe_checkout_complete",
      sw_checkout_id: "sw_checkout_1",
      checkout_context_id: "ctx_1",
      product_identifier: "test:price_1:no-trial",
      post_purchase_behavior: "GRANT_ACCESS",
    });
    // An SDK from 4.14.0 redeems the purchase itself.
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("forgets the warmed sessions, so the next purchase never reopens a paid one", async () => {
    const { session } = fakeSession({ sdkVersionPadded: "004.014.000" });
    const sessions = sessionsFor(session);
    sessions.cache.set("primary", embedded);

    await reportCompletedCheckout(session, paid);

    expect(sessions.cache.get("primary")).toBeNull();
  });

  it("binds a purchase made on the web half of a teleport to it instead of redeeming it here", async () => {
    Reflect.set(window, "__SW_TELEPORT__", { id: "v1:tp", route: "checkout" });
    try {
      const { session, postMessage } = fakeSession({
        sdkVersionPadded: "004.013.999",
        teleport: { route: "checkout" },
      });
      const fetchMock = vi.fn(async () => new Response("{}"));
      vi.stubGlobal("fetch", fetchMock);

      await reportCompletedCheckout(session, paid);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toContain("checkout/session/complete");
      expect(init.keepalive).toBe(true);
      expect(postMessage.mock.calls.map(([message]) => message.event_name)).toEqual([
        "stripe_checkout_complete",
      ]);
    } finally {
      Reflect.deleteProperty(window, "__SW_TELEPORT__");
      vi.unstubAllGlobals();
    }
  });

  it("opens the app with the checkout, the product and the paywall's dismissal after a teleport purchase", async () => {
    Reflect.set(window, "__SW_TELEPORT__", {
      id: "v1:tp",
      route: "checkout",
      appLinkUrl: "https://acme.superwall.link/app-link/superwall/return",
    });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    try {
      const { session } = fakeSession({
        sdkVersionPadded: "004.018.000",
        teleport: { route: "checkout", completion: "direct" },
        postPurchase: "stay",
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("{}")),
      );

      await reportCompletedCheckout(session, paid);

      expect(go).toHaveBeenLastCalledWith(
        "https://acme.superwall.link/app-link/superwall/return?reason=purchased&checkout_context_id=ctx_1&product_identifier=test%3Aprice_1%3Ano-trial&should_dismiss=false",
      );
    } finally {
      go.mockRestore();
      Reflect.deleteProperty(window, "__SW_TELEPORT__");
      vi.unstubAllGlobals();
    }
  });

  it("opens the app with the purchase's own dismissal when it overrides the paywall's", async () => {
    Reflect.set(window, "__SW_TELEPORT__", {
      id: "v1:tp",
      route: "checkout",
      appLinkUrl: "https://acme.superwall.link/app-link/superwall/return",
    });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { session } = fakeSession({
        sdkVersionPadded: "004.018.000",
        teleport: { route: "checkout", completion: "direct" },
        postPurchase: "stay",
      });
      vi.spyOn(sessionsFor(session), "begin").mockRejectedValue(new Error("offline"));
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("{}")),
      );
      await purchaseOnWeb(session, "primary", "sheet", { postPurchase: "dismiss" });

      await reportCompletedCheckout(session, { ...paid, referenceName: "primary" });

      expect(go).toHaveBeenLastCalledWith(
        "https://acme.superwall.link/app-link/superwall/return?reason=purchased&checkout_context_id=ctx_1&product_identifier=test%3Aprice_1%3Ano-trial&should_dismiss=true",
      );
    } finally {
      go.mockRestore();
      error.mockRestore();
      Reflect.deleteProperty(window, "__SW_TELEPORT__");
      vi.unstubAllGlobals();
    }
  });

  it("redeems the purchase itself on an SDK too old to do it", async () => {
    const { session, postMessage } = fakeSession({ sdkVersionPadded: "004.013.999" });
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ redemptionUrl: "myapp://redeem/abc" })),
    );
    vi.stubGlobal("fetch", fetchMock);

    await reportCompletedCheckout(session, embedded);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("checkout/session/complete");
    expect(JSON.parse(String(init.body))).toEqual({ checkoutContextId: "ctx_1" });
    expect(init.headers).toMatchObject({ Authorization: "Bearer pk_test" });
    expect(postMessage.mock.calls.at(-1)?.[0]).toEqual({
      event_name: "open_deep_link",
      link: "myapp://redeem/abc",
    });
    vi.unstubAllGlobals();
  });

  it("says so when the backend hands back no link, and when the call fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}))),
    );
    const empty = fakeSession({ sdkVersionPadded: "004.013.999" });
    await reportCompletedCheckout(empty.session, embedded);
    expect(warn).toHaveBeenCalledWith("The checkout backend returned no redemption URL.");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    const offline = fakeSession({ sdkVersionPadded: "004.013.999" });
    await reportCompletedCheckout(offline.session, embedded);
    expect(error).toHaveBeenCalledWith("Redeeming the web purchase failed:", expect.any(Error));

    expect(
      empty.postMessage.mock.calls.every(([message]) => message.event_name !== "open_deep_link"),
    ).toBe(true);
    vi.unstubAllGlobals();
  });

  it("cannot redeem without a public API key, and says so", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { session } = fakeSession({ sdkVersionPadded: "004.013.999", publicApiKey: "" });

    await reportCompletedCheckout(session, embedded);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      "Cannot redeem a web purchase: the host sent no public API key.",
    );
    vi.unstubAllGlobals();
  });

  it("reports every completion while the paywall is mounted, and none after", async () => {
    const { session, postMessage } = fakeSession({ sdkVersionPadded: "004.014.000" });
    const stop = watchCompletedCheckouts(session);

    checkoutEvents.dispatch("PAYMENT_SUCCESS", { session: embedded });
    await flushMicrotasks();
    expect(postMessage.mock.calls.map(([message]) => message.event_name)).toEqual([
      "stripe_checkout_complete",
    ]);

    stop();
    checkoutEvents.dispatch("PAYMENT_SUCCESS", { session: embedded });
    await flushMicrotasks();
    expect(postMessage).toHaveBeenCalledOnce();
  });
});

const COMPLETION = {
  entitlementsToken: "ent_1",
  claimed: true,
  redemptionCodes: [{ code: "redemption_1", claimed: true }],
};

describe("a checkout completed inside the Web SDK", () => {
  type Holder = typeof window & { webPaywallCtrl?: { props?: { clientSurface?: unknown } } };
  afterEach(() => {
    delete (window as Holder).webPaywallCtrl;
  });

  it("self-claims the redemption first and hands the SDK the entitlements token", async () => {
    (window as Holder).webPaywallCtrl = { props: { clientSurface: "web-sdk" } };
    const { session, postMessage } = fakeSession({ sdkVersionPadded: "004.014.000" });
    const claim = vi.spyOn(sessionsFor(session), "completeWebapp").mockResolvedValue(COMPLETION);
    vi.stubGlobal("fetch", vi.fn());

    await reportCompletedCheckout(session, { ...embedded, postPurchaseBehavior: "GRANT_ACCESS" });

    expect(claim).toHaveBeenCalledWith("ctx_1");
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        event_name: "stripe_checkout_complete",
        entitlements_token: "ent_1",
      }),
    );
    vi.unstubAllGlobals();
  });

  it("skips the claim for behaviors that do not bind the entitlement", async () => {
    (window as Holder).webPaywallCtrl = { props: { clientSurface: "web-sdk" } };
    const { session, postMessage } = fakeSession({ sdkVersionPadded: "004.014.000" });
    const claim = vi.spyOn(sessionsFor(session), "completeWebapp");
    vi.stubGlobal("fetch", vi.fn());

    await reportCompletedCheckout(session, { ...embedded, postPurchaseBehavior: "REDEEM" });

    expect(claim).not.toHaveBeenCalled();
    expect(postMessage.mock.calls[0]?.[0]).not.toHaveProperty("entitlements_token");
    vi.unstubAllGlobals();
  });

  it("hands its host the claim on stripe_checkout_complete and leaves the rest to it", async () => {
    (window as Holder).webPaywallCtrl = { props: { clientSurface: "web-sdk" } };
    const { session, postMessage } = fakeSession({ sdkVersionPadded: "000.002.009" });
    vi.spyOn(sessionsFor(session), "completeWebapp").mockResolvedValue(COMPLETION);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    await reportCompletedCheckout(session, { ...embedded, postPurchaseBehavior: "GRANT_ACCESS" });

    expect(postMessage.mock.calls.map(([message]) => message.event_name)).toEqual([
      "stripe_checkout_complete",
    ]);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        event_name: "stripe_checkout_complete",
        checkout_context_id: "ctx_1",
        post_purchase_behavior: "GRANT_ACCESS",
        claimed: true,
        redemption_codes: [{ code: "redemption_1", claimed: true }],
        entitlements_token: "ent_1",
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("still tells the SDK when the claim fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    (window as Holder).webPaywallCtrl = { props: { clientSurface: "web-sdk" } };
    const { session, postMessage } = fakeSession({ sdkVersionPadded: "004.014.000" });
    vi.spyOn(sessionsFor(session), "completeWebapp").mockRejectedValue(new Error("nope"));
    vi.stubGlobal("fetch", vi.fn());

    await reportCompletedCheckout(session, embedded);

    expect(error).toHaveBeenCalledWith(
      "Completing the Web SDK checkout failed:",
      expect.any(Error),
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ event_name: "stripe_checkout_complete" }),
    );
    expect(postMessage.mock.calls[0]?.[0]).not.toHaveProperty("entitlements_token");
    vi.unstubAllGlobals();
  });
});

describe("resolutionOf", () => {
  it("maps the post-purchase choice to what the web host reads", () => {
    expect(resolutionOf(undefined)).toBeUndefined();
    expect(resolutionOf("dismiss")).toBeUndefined();
    expect(resolutionOf("stay")).toEqual({ type: "paywall" });
    expect(resolutionOf("redeem")).toEqual({ type: "redeem" });
    expect(resolutionOf({ redirect: "https://app.example.com/welcome" })).toEqual({
      type: "redirect",
      url: "https://app.example.com/welcome",
    });
  });
});

describe("post-purchase and metadata on a completed checkout", () => {
  it("carries the config's post-purchase resolution to the SDK", async () => {
    const { session, postMessage } = fakeSession({
      sdkVersionPadded: "004.014.000",
      postPurchase: "redeem",
    });
    vi.stubGlobal("fetch", vi.fn());

    await reportCompletedCheckout(session, embedded);

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        event_name: "stripe_checkout_complete",
        post_purchase_resolution: { type: "redeem" },
      }),
    );
    vi.unstubAllGlobals();
  });

  it("writes the purchase's metadata onto the Stripe object before the SDK acts", async () => {
    const { session } = fakeSession({ sdkVersionPadded: "004.014.000", checkout: "sheet" });
    const attach = vi.spyOn(sessionsFor(session), "attachMetadata").mockResolvedValue(undefined);
    vi.spyOn(sessionsFor(session), "begin").mockResolvedValue(embedded);
    vi.stubGlobal("fetch", vi.fn());
    const stop = watchCompletedCheckouts(session);

    const outcome = purchaseOnWeb(session, "primary", "sheet", {
      stripeMetadata: { quiz_session: "sess_1" },
    });
    // Let begin() resolve and openEmbeddedSheet subscribe before the sheet reports in.
    await flushMicrotasks();
    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("PAYMENT_SUCCESS", { session: embedded });
    await expect(outcome).resolves.toEqual({ status: "completed" });
    await flushMicrotasks();

    expect(attach).toHaveBeenCalledWith("ctx_1", { quiz_session: "sess_1" });
    stop();
    vi.unstubAllGlobals();
  });

  it("keeps the purchase when writing metadata fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { session } = fakeSession({ sdkVersionPadded: "004.014.000", checkout: "sheet" });
    vi.spyOn(sessionsFor(session), "attachMetadata").mockRejectedValue(new Error("nope"));
    vi.spyOn(sessionsFor(session), "begin").mockResolvedValue(embedded);
    vi.stubGlobal("fetch", vi.fn());
    const stop = watchCompletedCheckouts(session);

    const outcome = purchaseOnWeb(session, "primary", "sheet", {
      stripeMetadata: { plan: "annual" },
    });
    await flushMicrotasks();
    checkoutEvents.dispatch("EMBEDDED_READY", { clientSecret: embedded.clientSecret });
    checkoutEvents.dispatch("PAYMENT_SUCCESS", { session: embedded });
    await expect(outcome).resolves.toEqual({ status: "completed" });
    await flushMicrotasks();

    expect(error).toHaveBeenCalledWith("Attaching checkout metadata failed:", expect.any(Error));
    stop();
    vi.unstubAllGlobals();
  });
});

describe("an SDK that cannot host payment", () => {
  it("sends the shopper to the hosted page instead of opening a sheet", async () => {
    const { session } = fakeSession({ sdkVersionPadded: "004.009.000", checkout: "sheet" });
    const begin = vi.spyOn(sessionsFor(session), "begin").mockResolvedValue(redirect);

    await expect(purchaseOnWeb(session, "primary", "sheet")).resolves.toEqual({
      status: "abandoned",
    });

    expect(begin).toHaveBeenCalledWith({
      referenceName: "primary",
      mode: "external",
      scope: "external",
    });
    expect(window.location.hash).toBe("#hosted");
  });

  it("does not open the wallet either", async () => {
    const { session } = fakeSession({ sdkVersionPadded: "004.009.000", checkout: "applePay" });
    const wallet = vi.spyOn(applePayFor(session), "purchase");
    vi.spyOn(sessionsFor(session), "begin").mockResolvedValue(redirect);

    await purchaseOnWeb(session, "primary", "applePay");

    expect(wallet).not.toHaveBeenCalled();
  });

  it("warms the hosted page it will send the shopper to, not the sheet", () => {
    const { session } = fakeSession({ sdkVersionPadded: "004.009.000", checkout: "sheet" });
    const warm = vi.spyOn(sessionsFor(session), "prefetch").mockResolvedValue(null);
    reprefetch(session);
    expect(warm).toHaveBeenCalledWith(expect.objectContaining({ mode: "external" }));
  });
});

describe("a hosted checkout the shopper leaves the paywall for", () => {
  const nativeHost = () => {
    vi.stubGlobal("webkit", {
      messageHandlers: { paywallMessageHandler: { postMessage: vi.fn() } },
    });
  };

  const statuses = (...replies: unknown[]) => {
    const queue = [...replies];
    const fetchMock = vi.fn(async (url: string) => {
      if (!url.includes("checkout/status")) return new Response(JSON.stringify({}));
      const reply = queue.length > 1 ? queue.shift() : queue[0];
      return new Response(JSON.stringify(reply));
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("asks the SDK to open it, then watches the backend until it completes", async () => {
    nativeHost();
    vi.useFakeTimers();
    const fetchMock = statuses(
      { status: "pending" },
      { status: "completed", redemptionUrl: "myapp://redeem/abc" },
    );
    const { session, postMessage } = fakeSession({ sdkVersionPadded: "004.009.000" });

    const outcome = openHostedCheckout(session, redirect);
    expect(postMessage.mock.calls.map(([message]) => message.event_name)).toEqual([
      "initiate_web_checkout",
      "stripe_checkout_start",
      "open_url_external",
    ]);
    expect(postMessage.mock.calls[2]?.[0]).toMatchObject({ url: "#hosted" });

    await vi.advanceTimersByTimeAsync(4000);
    await expect(outcome).resolves.toEqual({ status: "completed" });

    expect(
      JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)),
    ).toEqual({
      checkoutId: "ctx_2",
    });
    const names = postMessage.mock.calls.map(([message]) => message.event_name);
    expect(names).toContain("stripe_checkout_complete");
    // The status already carried the link, so no second call to ask for one.
    expect(names.at(-1)).toBe("open_deep_link");
    expect(fetchMock.mock.calls.every(([url]) => url.includes("checkout/status"))).toBe(true);
  });

  it("resolves abandoned when the backend says the shopper walked away", async () => {
    nativeHost();
    vi.useFakeTimers();
    statuses({ status: "abandoned" });
    const { session, postMessage } = fakeSession();

    const outcome = openHostedCheckout(session, redirect);
    await vi.advanceTimersByTimeAsync(2000);

    await expect(outcome).resolves.toEqual({ status: "abandoned" });
    expect(postMessage.mock.calls.map(([message]) => message.event_name)).not.toContain(
      "stripe_checkout_complete",
    );
  });

  it("gives up after two minutes of a checkout nobody finished", async () => {
    nativeHost();
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchMock = statuses({ status: "pending" });
    const { session } = fakeSession();

    const outcome = openHostedCheckout(session, redirect);
    await vi.advanceTimersByTimeAsync(120_000);

    await expect(outcome).resolves.toEqual({ status: "abandoned" });
    expect(fetchMock).toHaveBeenCalledTimes(60);
    expect(warn).toHaveBeenCalledWith("Gave up watching a hosted checkout after two minutes.");
  });

  it("fails with the last reason the backend reported once the shopper walks away", async () => {
    nativeHost();
    vi.useFakeTimers();
    statuses(
      { status: "pending", failure: { code: "expired_card", message: "Your card has expired." } },
      { status: "pending" },
      { status: "abandoned" },
    );
    const { session } = fakeSession();

    const outcome = openHostedCheckout(session, redirect);
    await vi.advanceTimersByTimeAsync(6000);

    await expect(outcome).resolves.toEqual({
      status: "failed",
      failure: {
        reason: "expired_card",
        store: "stripe",
        code: "expired_card",
        message: "Your card has expired.",
      },
    });
  });

  it("fails with the reported reason when it gives up watching", async () => {
    nativeHost();
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    statuses({ status: "pending", failure: { code: "card_declined", declineCode: "fraudulent" } });
    const { session } = fakeSession();

    const outcome = openHostedCheckout(session, redirect);
    await vi.advanceTimersByTimeAsync(120_000);

    await expect(outcome).resolves.toMatchObject({
      status: "failed",
      failure: { reason: "fraud_suspected", declineCode: "fraudulent" },
    });
  });

  it("completes even after a failed attempt the shopper retried", async () => {
    nativeHost();
    vi.useFakeTimers();
    statuses(
      { status: "pending", failure: { code: "card_declined" } },
      { status: "completed", redemptionUrl: "myapp://redeem/abc" },
    );
    const { session } = fakeSession({ sdkVersionPadded: "004.014.000" });

    const outcome = openHostedCheckout(session, redirect);
    await vi.advanceTimersByTimeAsync(4000);

    await expect(outcome).resolves.toEqual({ status: "completed" });
  });

  it("reports each new decline as it sees it, once, before the retry is paid", async () => {
    nativeHost();
    vi.useFakeTimers();
    statuses(
      { status: "pending", failure: { code: "card_declined" } },
      { status: "pending", failure: { code: "card_declined" } },
      { status: "pending", failure: { code: "expired_card" } },
      { status: "completed", redemptionUrl: "myapp://redeem/abc" },
    );
    const { session } = fakeSession({ sdkVersionPadded: "004.014.000" });
    const onFailure = vi.fn();

    const outcome = openHostedCheckout(session, redirect, onFailure);
    await vi.advanceTimersByTimeAsync(8000);

    await expect(outcome).resolves.toEqual({ status: "completed" });
    expect(onFailure.mock.calls.map(([failure]) => failure.reason)).toEqual([
      "card_declined",
      "expired_card",
    ]);
  });

  it("keeps watching through a status call that fails", async () => {
    nativeHost();
    vi.useFakeTimers();
    let asked = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        asked++;
        if (asked === 1) throw new Error("offline");
        return new Response(JSON.stringify({ status: "completed" }));
      }),
    );
    const { session } = fakeSession({ sdkVersionPadded: "004.014.000" });

    const outcome = openHostedCheckout(session, redirect);
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(outcome).resolves.toEqual({ status: "completed" });
  });

  it("navigates the page itself when no SDK is hosting the paywall", async () => {
    const { session, postMessage } = fakeSession();
    await expect(openHostedCheckout(session, redirect)).resolves.toEqual({ status: "abandoned" });
    expect(window.location.hash).toBe("#hosted");
    expect(
      postMessage.mock.calls
        .map(([message]) => message.event_name)
        .filter((name) => name !== "stripe_checkout_diagnostic"),
    ).toEqual(["initiate_web_checkout", "stripe_checkout_start"]);
  });
});

type Holder = Window & { webPaywallCtrl?: unknown };
const customSession = {
  checkoutContextId: "ctx_custom",
  checkoutUrl: "https://pay.vendor.test/c/1",
  customTransactionId: "txn_custom",
};

const customPaywall = ({
  publicApiKey = "pk_test",
  postPurchase,
}: {
  publicApiKey?: string;
  postPurchase?: import("@superwall/runtime").SuperwallPostPurchase;
} = {}) => {
  const product = {
    reference: "primary",
    productId: "custom|pro_monthly",
    variables: { rawPrice: "9.99", currencyCode: "EUR" },
    source: "sdk" as const,
  };
  const postMessage = vi.fn();
  const paywall: PaywallSession = {
    getSnapshot: () =>
      ({
        device: { publicApiKey },
        user: { appUserId: "user_1" },
        params: {},
        products: [product],
        productsByReference: { primary: product },
        introductoryOffer: { eligible: false },
        config: postPurchase === undefined ? {} : { postPurchase },
      }) as unknown as ReturnType<PaywallSession["getSnapshot"]>,
    postMessage,
  };
  return { paywall, postMessage };
};

const onHostedPage = (surface = "web-direct") => {
  (window as Holder).webPaywallCtrl = { props: { clientSurface: surface } };
  vi.stubGlobal("webkit", { messageHandlers: { paywallMessageHandler: {} } });
  const assign = vi.fn();
  vi.stubGlobal("location", {
    href: "https://acme.superwall.app/pro",
    hostname: "acme.superwall.app",
    search: "",
    hash: "",
    assign,
  });
  return assign;
};

const answer = (body: unknown, status = 200) => {
  const fetchMock = vi.fn(async () => Response.json(body, { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const sent = (postMessage: ReturnType<typeof vi.fn>) =>
  postMessage.mock.calls.map(([message]) => message);

describe("purchaseCustomStoreOnWeb", () => {
  afterEach(() => {
    delete (window as Holder).webPaywallCtrl;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("keeps the return record, posts the start and sends the tab to the store's checkout", async () => {
    const assign = onHostedPage();
    answer(customSession);
    const { paywall, postMessage } = customPaywall();

    const pending = purchaseCustomStoreOnWeb(paywall, "primary");
    await flushMicrotasks();
    expect(isLoading()).toBe(true);
    await expect(pending).resolves.toBe("abandoned");

    expect(assign).toHaveBeenCalledWith(customSession.checkoutUrl);
    expect(sent(postMessage)).toEqual([
      {
        event_name: "custom_checkout_start",
        checkout_context_id: "ctx_custom",
        product_identifier: "custom|pro_monthly",
        custom_transaction_id: "txn_custom",
      },
    ]);
    const record = JSON.parse(
      window.sessionStorage.getItem(`${RETURN_KEY_PREFIX}ctx_custom`) ?? "",
    );
    expect(record).toMatchObject({
      version: 1,
      checkoutContextId: "ctx_custom",
      paywallUrl: "https://acme.superwall.app/pro",
      productReference: "primary",
      productIdentifier: "custom|pro_monthly",
      customTransactionId: "txn_custom",
      price: { value: 9.99, currency: "EUR" },
      resolution: { type: "default" },
      buyer: { appUserId: "user_1" },
    });
  });

  it("records the purchase's own destination over the paywall's", async () => {
    onHostedPage();
    answer(customSession);
    const { paywall } = customPaywall({ postPurchase: "stay" });

    await purchaseCustomStoreOnWeb(paywall, "primary", {
      postPurchase: { redirect: "https://acme.test/thanks" },
    });
    const record = JSON.parse(
      window.sessionStorage.getItem(`${RETURN_KEY_PREFIX}ctx_custom`) ?? "",
    );
    expect(record.resolution).toEqual({ type: "redirect", url: "https://acme.test/thanks" });

    window.sessionStorage.clear();
    await purchaseCustomStoreOnWeb(customPaywall({ postPurchase: "stay" }).paywall, "primary");
    expect(
      JSON.parse(window.sessionStorage.getItem(`${RETURN_KEY_PREFIX}ctx_custom`) ?? "").resolution,
    ).toEqual({ type: "paywall" });
  });

  it("still opens the checkout when storage is off", async () => {
    const assign = onHostedPage();
    answer(customSession);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(purchaseCustomStoreOnWeb(customPaywall().paywall, "primary")).resolves.toBe(
      "abandoned",
    );
    expect(assign).toHaveBeenCalledWith(customSession.checkoutUrl);
  });

  it("fails without navigating when the session is refused, and lets the buyer try again", async () => {
    const assign = onHostedPage();
    const fetchMock = answer({ _tag: "Nope", message: "No checkout endpoint" }, 404);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { paywall, postMessage } = customPaywall();

    await expect(purchaseCustomStoreOnWeb(paywall, "primary")).resolves.toBe("failed");
    expect(assign).not.toHaveBeenCalled();
    expect(isLoading()).toBe(false);
    expect(error).toHaveBeenCalledWith("[superwall] No checkout endpoint", expect.anything());
    expect(sent(postMessage)).toEqual([
      {
        event_name: "custom_checkout_fail",
        product_identifier: "custom|pro_monthly",
        message: "No checkout endpoint",
      },
    ]);

    await purchaseCustomStoreOnWeb(paywall, "primary");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses a custom store product under the Web SDK, as paywall.js does", async () => {
    onHostedPage("web-sdk");
    const fetchMock = answer(customSession);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { paywall, postMessage } = customPaywall();

    await expect(purchaseCustomStoreOnWeb(paywall, "primary")).resolves.toBe("failed");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sent(postMessage)).toEqual([
      {
        event_name: "custom_checkout_fail",
        product_identifier: "custom|pro_monthly",
        message: "Custom store products aren't supported in the Web SDK yet",
      },
    ]);
  });

  it("records the price in USD when the product names no currency", async () => {
    onHostedPage();
    answer(customSession);
    const { paywall } = customPaywall();
    const snapshot = paywall.getSnapshot();
    const product = { ...snapshot.productsByReference.primary, variables: { rawPrice: "9.99" } };
    paywall.getSnapshot = () => ({
      ...snapshot,
      productsByReference: { primary: product },
    });

    await purchaseCustomStoreOnWeb(paywall, "primary");
    expect(
      JSON.parse(window.sessionStorage.getItem(`${RETURN_KEY_PREFIX}ctx_custom`) ?? "").price,
    ).toEqual({ value: 9.99, currency: "USD" });
  });

  it("fails with a plain message when the request throws something other than an Error", async () => {
    const assign = onHostedPage();
    answer(customSession);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { paywall, postMessage } = customPaywall();
    const snapshot = paywall.getSnapshot();
    paywall.getSnapshot = () => ({
      ...snapshot,
      get user(): never {
        throw "boom";
      },
    });

    await expect(purchaseCustomStoreOnWeb(paywall, "primary")).resolves.toBe("failed");
    expect(assign).not.toHaveBeenCalled();
    expect(sent(postMessage)).toEqual([
      {
        event_name: "custom_checkout_fail",
        product_identifier: "custom|pro_monthly",
        message: "Custom store checkout failed",
      },
    ]);
  });

  it("fails without a public API key or a product", async () => {
    onHostedPage();
    const fetchMock = answer(customSession);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      purchaseCustomStoreOnWeb(customPaywall({ publicApiKey: "" }).paywall, "primary"),
    ).resolves.toBe("failed");
    await expect(purchaseCustomStoreOnWeb(customPaywall().paywall, "missing")).resolves.toBe(
      "failed",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("starts no second checkout while one is under way, until the page comes back from the cache", async () => {
    onHostedPage();
    const fetchMock = answer(customSession);
    const { paywall } = customPaywall();

    const first = purchaseCustomStoreOnWeb(paywall, "primary");
    await expect(purchaseCustomStoreOnWeb(paywall, "primary")).resolves.toBe("abandoned");
    await first;
    await purchaseCustomStoreOnWeb(paywall, "primary");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    await purchaseCustomStoreOnWeb(paywall, "primary");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(isLoading()).toBe(false);
    await purchaseCustomStoreOnWeb(paywall, "primary");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
