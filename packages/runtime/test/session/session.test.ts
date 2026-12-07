import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SuperwallConfig } from "../../src/config";
import { createSuperwallSession } from "../../src/session";
import { TestTransport } from "../support/testTransport";

const createSession = (config?: SuperwallConfig) => {
  const transport = new TestTransport();
  const session = createSuperwallSession({ transport, config });
  session.start();
  return { session, transport };
};

describe("products", () => {
  it("merges products and template variables from incoming messages", () => {
    const { session, transport } = createSession();

    transport.accept({
      event_name: "products",
      products: [{ product: "primary", productId: "pro_3999_year" }],
    });
    transport.accept({
      event_name: "template_variables",
      variables: { products: [{ primary: { price: "$39.99", period: "year" } }] },
    });

    expect(session.getSnapshot().products).toEqual([
      {
        reference: "primary",
        productId: "pro_3999_year",
        source: "sdk",
        variables: { price: "$39.99", period: "year" },
      },
    ]);
  });

  it("opens with the products the build baked inline, and lets the host's variables win key by key", () => {
    const transport = new TestTransport();
    const session = createSuperwallSession({
      transport,
      config: { products: { card14: "live:price_1:14days-free", annual: "pro_3999_year" } },
      inlineProducts: {
        card14: { price: "$59.99", period: "year", trialPeriodDays: 14 },
        stray: { price: "$1.00" },
      },
    });
    session.start();

    expect(session.getSnapshot().productsByReference.card14).toEqual({
      reference: "card14",
      productId: "live:price_1:14days-free",
      source: "inline",
      variables: expect.objectContaining({ price: "$59.99", period: "year", trialPeriodDays: 14 }),
    });
    expect(session.getSnapshot().productsByReference.stray?.productId).toBeUndefined();

    transport.accept({
      event_name: "products",
      products: [
        { product: "annual", productId: "pro_3999_year" },
        { product: "card14", productId: "live:price_1:14days-free" },
      ],
    });
    transport.accept({
      event_name: "template_variables",
      variables: {
        products: [
          { annual: { price: "$39.99" } },
          { card14: { identifier: "card14", price: "$49.99" } },
        ],
      },
    });

    const { productsByReference } = session.getSnapshot();
    expect(productsByReference.annual?.variables).toEqual({ price: "$39.99" });
    expect(productsByReference.card14?.variables).toMatchObject({
      identifier: "card14",
      price: "$49.99",
      period: "year",
      trialPeriodDays: 14,
    });
  });

  it("has no products until a host delivers them, and then carries exactly what it sent", () => {
    const { session, transport } = createSession({
      products: { primary: "pro_3999_year", secondary: { productId: "pro_999_month" } },
    });
    expect(session.getSnapshot().products).toEqual([]);

    transport.accept({
      event_name: "products",
      products: [
        { product: "primary", productId: "pro_3999_year" },
        { product: "secondary", productId: "pro_999_month" },
      ],
    });
    transport.accept({
      event_name: "template_variables",
      variables: {
        products: [{ primary: { price: "$39.99" } }, { secondary: { price: "$9.99" } }],
      },
    });

    const { productsByReference } = session.getSnapshot();
    expect(productsByReference.primary).toMatchObject({
      productId: "pro_3999_year",
      variables: { price: "$39.99" },
    });
    expect(productsByReference.secondary).toMatchObject({
      productId: "pro_999_month",
      variables: { price: "$9.99" },
    });
  });

  it("keeps template variables without products from touching the product list", () => {
    const { session, transport } = createSession();
    const before = session.getSnapshot().products;
    transport.accept({ event_name: "template_variables", variables: { device: {} } });
    expect(session.getSnapshot().products).toBe(before);
  });
});

describe("variables", () => {
  it("exposes device, user, params and the experiment", () => {
    const { session, transport } = createSession();

    transport.accept({
      event_name: "template_variables",
      variables: {
        device: { platform: "iOS", locale: "en_US" },
        user: { firstName: "Ada" },
        params: { source: "onboarding" },
      },
    });
    transport.accept({
      event_name: "experiment",
      experimentId: "exp_1",
      variantId: "var_2",
      campaignId: "cmp_3",
    });

    const snapshot = session.getSnapshot();
    expect(snapshot.device).toEqual({ platform: "iOS", locale: "en_US" });
    expect(snapshot.user).toEqual({ firstName: "Ada" });
    expect(snapshot.params).toEqual({ source: "onboarding" });
    expect(snapshot.experiment).toEqual({
      experimentId: "exp_1",
      variantId: "var_2",
      campaignId: "cmp_3",
    });
  });
});

describe("variables known before the host speaks", () => {
  const config: SuperwallConfig = {
    localization: {
      defaultLocale: "en",
      messages: { en: { title: "Go Pro" }, de: { title: "Hol dir Pro" } },
    },
  };

  it("open the session with that device, user, params and locale, without listening", () => {
    const session = createSuperwallSession({
      transport: new TestTransport(),
      config,
      variables: {
        device: { deviceLocale: "de_DE", platform: "iOS" },
        user: { aliasId: "a1" },
        params: { source: "teleport" },
      },
    });

    const snapshot = session.getSnapshot();
    expect(snapshot.status).toBe("idle");
    expect(snapshot.device).toEqual({ deviceLocale: "de_DE", platform: "iOS" });
    expect(snapshot.user).toEqual({ aliasId: "a1" });
    expect(snapshot.params).toEqual({ source: "teleport" });
    expect(snapshot.locale).toBe("de");
    expect(session.t("title")).toBe("Hol dir Pro");
    expect(snapshot.state).toMatchObject({ user: { aliasId: "a1" } });
  });

  it("open with the products they carry, merged over the prices the build baked inline", () => {
    const session = createSuperwallSession({
      transport: new TestTransport(),
      config: { products: { card14: "live:price_1:14days-free" } },
      inlineProducts: { card14: { price: "$59.99", period: "year", trialPeriodDays: 14 } },
      variables: { products: [{ card14: { price: "$49.99" } }] },
    });

    expect(session.getSnapshot().productsByReference.card14?.variables).toEqual(
      expect.objectContaining({ price: "$49.99", period: "year", trialPeriodDays: 14 }),
    );
  });

  it("are not the host's answer, so a write before the host's first state still survives it", () => {
    const transport = new TestTransport();
    const session = createSuperwallSession({ transport, variables: { user: { aliasId: "a1" } } });
    session.start();

    session.setUserAttributes({ plan: "pro" });
    transport.accept({
      event_name: "template_variables",
      variables: { user: { aliasId: "a1", plan: "stale" } },
    });

    expect(session.getSnapshot().user).toEqual({ aliasId: "a1", plan: "pro" });
  });
});

describe("introductory offer", () => {
  it("derives eligibility from the substitutions prefix", () => {
    const { session, transport } = createSession();
    expect(session.getSnapshot().introductoryOffer.eligible).toBeUndefined();

    transport.accept({ event_name: "template_substitutions_prefix", prefix: "freeTrial" });
    expect(session.getSnapshot().introductoryOffer.eligible).toBe(true);
    expect(session.getSnapshot().state).toMatchObject({ products: { hasIntroductoryOffer: true } });

    transport.accept({ event_name: "template_substitutions_prefix", prefix: null });
    expect(session.getSnapshot().introductoryOffer.eligible).toBe(false);
  });

  it("opens with the eligibility it was given, before any host message", () => {
    const session = createSuperwallSession({
      transport: new TestTransport(),
      introductoryOffer: { eligible: true },
    });

    expect(session.getSnapshot().introductoryOffer.eligible).toBe(true);
    expect(session.getSnapshot().state).toMatchObject({ products: { hasIntroductoryOffer: true } });
    expect(session.getSnapshot().variables).toEqual({});
  });
});

describe("localization", () => {
  const config: SuperwallConfig = {
    localization: {
      defaultLocale: "en",
      messages: {
        en: { paywall: { title: "Go Pro", ctaTrial: "Start {days}-day free trial" } },
        de: { paywall: { title: "Hol dir Pro" } },
      },
    },
  };

  it("translates with interpolation and falls back to the key", () => {
    const { session } = createSession(config);
    expect(session.getSnapshot().locale).toBe("en");
    expect(session.t("paywall.title")).toBe("Go Pro");
    expect(session.t("paywall.ctaTrial", { days: 7 })).toBe("Start 7-day free trial");
    expect(session.t("Literal copy stays as-is")).toBe("Literal copy stays as-is");
  });

  it("resolves the locale from device variables and supports overrides", () => {
    const { session, transport } = createSession(config);

    transport.accept({
      event_name: "template_variables",
      variables: { device: { deviceLocale: "de_DE" } },
    });
    expect(session.getSnapshot().locale).toBe("de");
    expect(session.t("paywall.title")).toBe("Hol dir Pro");
    expect(session.t("paywall.ctaTrial", { days: 7 })).toBe("Start 7-day free trial");

    session.setLocale("en");
    expect(session.t("paywall.title")).toBe("Go Pro");
  });

  it("resolves device and override locales to script-named catalogs", () => {
    const { session, transport } = createSession({
      localization: {
        defaultLocale: "en",
        messages: {
          en: { title: "Go Pro" },
          "zh-Hant": { title: "升級專業版" },
          "zh-Hans": { title: "升级专业版" },
        },
      },
    });

    transport.accept({
      event_name: "template_variables",
      variables: { device: { deviceLocale: "zh_TW" } },
    });
    expect(session.getSnapshot().locale).toBe("zh-Hant");
    expect(session.t("title")).toBe("升級專業版");

    session.setLocale("zh-CN");
    expect(session.getSnapshot().locale).toBe("zh-Hans");

    session.setLocale("zh-Hant");
    expect(session.getSnapshot().locale).toBe("zh-Hant");
  });

  it("localizes period and periodly to the device locale and again on override", () => {
    const { session, transport } = createSession();

    transport.accept({
      event_name: "template_variables",
      variables: {
        device: { deviceLocale: "es_ES" },
        products: [{ primary: { price: "$39.99", period: "year", periodly: "yearly" } }],
      },
    });
    expect(session.getSnapshot().productsByReference.primary?.variables).toMatchObject({
      period: "año",
      periodly: "anual",
    });

    session.setLocale("pt_BR");
    expect(session.getSnapshot().productsByReference.primary?.variables.period).toBe("ano");

    session.setLocale(undefined);
    expect(session.getSnapshot().productsByReference.primary?.variables.period).toBe("año");
  });
});

describe("trial reminder", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-16T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("schedules the configured reminder on freeTrial_start, localized, for the open paywall", () => {
    const { transport } = createSession({
      notifications: {
        trialReminder: {
          title: "notifications.trialTitle",
          body: "Plain body",
          beforeTrialEndDays: 1,
        },
      },
      localization: {
        defaultLocale: "en",
        messages: { en: { notifications: { trialTitle: "Trial ending soon" } } },
      },
    });

    transport.accept({
      event_name: "paywall_open",
      paywall_id: "pw_1",
      paywall_identifier: "pw-identifier",
    });
    transport.accept({
      event_name: "freeTrial_start",
      product_identifier: "pro_3999_year",
      trial_end_date: "2026-07-23T00:00:00Z",
    });

    expect(transport.outgoing.at(-1)).toEqual({
      event_name: "schedule_notification",
      id: "pw-identifier_TRIAL_STARTED",
      type: "TRIAL_STARTED",
      title: "Trial ending soon",
      body: "Plain body",
      delay: 6 * 24 * 60 * 60 * 1000,
    });
  });

  it("hands dynamic reminders the host's product", () => {
    const { transport } = createSession({
      products: { primary: "pro_3999_year" },
      notifications: {
        trialReminder: ({ product }) => ({
          title: product?.reference ?? "none",
          body: "b",
          delayMs: 1,
        }),
      },
    });

    transport.accept({
      event_name: "products",
      products: [{ product: "primary", productId: "pro_3999_year" }],
    });
    transport.accept({
      event_name: "freeTrial_start",
      product_identifier: "pro_3999_year",
      trial_end_date: "2026-07-23T00:00:00Z",
    });

    expect(transport.outgoing.at(-1)).toMatchObject({
      event_name: "schedule_notification",
      title: "primary",
    });
  });

  it("posts nothing without a schedulable reminder", () => {
    const { transport } = createSession({
      notifications: { trialReminder: { title: "T", body: "B" } },
    });
    transport.accept({ event_name: "freeTrial_start", product_identifier: "p" });
    expect(transport.outgoing).toEqual([]);
  });
});

describe("configure", () => {
  it("a late-arriving config never invents products", () => {
    const { session } = createSession();
    session.configure({ products: { primary: "pro_3999_year" } });
    expect(session.getSnapshot().products).toEqual([]);
    expect(session.getSnapshot().config).toEqual({ products: { primary: "pro_3999_year" } });
  });

  it("never overwrites host-delivered products and ignores the same config object", () => {
    const { session, transport } = createSession();
    transport.accept({
      event_name: "products",
      products: [{ product: "primary", productId: "sdk_product" }],
    });

    const config: SuperwallConfig = { products: { primary: "config_product" } };
    session.configure(config);
    expect(session.getSnapshot().productsByReference.primary?.productId).toBe("sdk_product");
    expect(session.getSnapshot().introductoryOffer).toEqual({});

    const before = session.getSnapshot();
    session.configure(config);
    expect(session.getSnapshot()).toBe(before);
  });
});

describe("start", () => {
  it("listens once and pings whenever asked", () => {
    const transport = new TestTransport();
    const session = createSuperwallSession({ transport });
    session.start({ sendPing: true });
    session.start({ sendPing: true });
    expect(session.getSnapshot().status).toBe("listening");
    expect(transport.outgoing.filter((message) => message.event_name === "ping")).toHaveLength(2);
  });
});

describe("events and subscriptions", () => {
  it("notifies typed event handlers and supports unsubscribe", () => {
    const { session, transport } = createSession();
    const onPaywallOpen = vi.fn();
    const onAnyMessage = vi.fn();
    const unsubscribe = session.on("paywall_open", onPaywallOpen);
    session.on("message", onAnyMessage);

    transport.accept({ event_name: "paywall_open", paywall_id: "pw_1", paywall_identifier: "pw" });
    expect(onPaywallOpen).toHaveBeenCalledWith(expect.objectContaining({ paywall_id: "pw_1" }));

    unsubscribe();
    transport.accept({ event_name: "paywall_open", paywall_id: "pw_2", paywall_identifier: "pw" });
    expect(onPaywallOpen).toHaveBeenCalledTimes(1);
    expect(onAnyMessage).toHaveBeenCalledTimes(2);
  });

  it("emits messages the session keeps no state for", () => {
    const { session, transport } = createSession();
    const seen: string[] = [];
    session.on("message", (message) => seen.push(message.event_name));
    transport.accept({ event_name: "substitution_editor_focused" });
    expect(seen).toEqual(["substitution_editor_focused"]);
  });

  it("notifies snapshot subscribers on changes and stops after unsubscribe", () => {
    const { session, transport } = createSession();
    const listener = vi.fn();
    const unsubscribe = session.subscribe(listener);

    transport.accept({ event_name: "template_substitutions_prefix", prefix: "freeTrial" });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    transport.accept({ event_name: "template_substitutions_prefix", prefix: null });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("ingestion", () => {
  it("accept and accept64 route through the transport into the snapshot", () => {
    const { session } = createSession();

    session.accept([
      { event_name: "products", products: [{ product: "primary", productId: "pro" }] },
    ]);
    expect(session.getSnapshot().productsByReference.primary).toBeDefined();

    const batch = [
      {
        event_name: "template_variables",
        variables: { products: [{ primary: { price: "$9.99" } }] },
      },
    ];
    session.accept64(Buffer.from(JSON.stringify(batch), "utf8").toString("base64"));
    expect(session.getSnapshot().productsByReference.primary?.variables.price).toBe("$9.99");
  });

  it("reports an undecodable accept64 payload instead of throwing", () => {
    const transport = new TestTransport();
    const onDecodeError = vi.fn();
    const session = createSuperwallSession({ transport, onDecodeError });

    expect(() => session.accept64("not base64 json %%%")).not.toThrow();
    expect(onDecodeError).toHaveBeenCalledTimes(1);
    expect(() => createSuperwallSession({ transport }).accept64("%%%")).not.toThrow();
  });
});

describe("per-platform settings", () => {
  const config: SuperwallConfig = {
    postPurchase: { ios: "dismiss", android: "stay" },
    scrollEnabled: { ios: false, android: true },
    featureGating: "gated",
  };

  it("resolves each per-platform value for the platform the host reports", () => {
    const { session, transport } = createSession(config);
    expect(session.getSnapshot().config).toEqual({ featureGating: "gated" });

    transport.accept({
      event_name: "template_variables",
      variables: { device: { platform: "Android" } },
    });
    expect(session.getSnapshot().config).toEqual({
      postPurchase: "stay",
      scrollEnabled: true,
      featureGating: "gated",
    });

    transport.accept({
      event_name: "template_variables",
      variables: { device: { platform: "iOS" } },
    });
    expect(session.getSnapshot().config).toMatchObject({
      postPurchase: "dismiss",
      scrollEnabled: false,
    });
  });

  it("resolves the ios value on a Mac, as the provider does", () => {
    const { session, transport } = createSession(config);
    transport.accept({
      event_name: "template_variables",
      variables: { device: { platform: "macOS" } },
    });
    expect(session.getSnapshot().config).toMatchObject({
      postPurchase: "dismiss",
      scrollEnabled: false,
    });
  });

  it("keeps a config without per-platform values as it is", () => {
    const plain: SuperwallConfig = { postPurchase: "stay" };
    const { session } = createSession(plain);
    expect(session.getSnapshot().config).toBe(plain);
  });

  it("keeps one resolved object while neither the config nor the platform changes", () => {
    const { session, transport } = createSession(config);
    transport.accept({
      event_name: "template_variables",
      variables: { device: { platform: "Android" } },
    });
    const first = session.getSnapshot().config;
    session.configure(config);
    transport.accept({
      event_name: "template_variables",
      variables: { device: { platform: "Android", locale: "de_DE" } },
    });
    expect(session.getSnapshot().config).toBe(first);
  });

  it("re-resolves a newly configured config for the current platform", () => {
    const { session, transport } = createSession(config);
    transport.accept({
      event_name: "template_variables",
      variables: { device: { platform: "Android" } },
    });
    session.configure({ postPurchase: { android: "dismiss" } });
    expect(session.getSnapshot().config?.postPurchase).toBe("dismiss");
  });
});
