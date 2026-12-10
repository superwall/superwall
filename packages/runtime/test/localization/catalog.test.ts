import { describe, expect, it } from "vitest";
import { createTranslator } from "../../src/localization";

const localization = {
  defaultLocale: "en",
  messages: {
    en: {
      paywall: { title: "Go Pro", cta: "Start {days}-day trial for {price}" },
      plain: "Plain",
    },
    de: { paywall: { title: "Hol dir Pro" } },
    "pt-BR": { paywall: { title: "Seja Pro" } },
  },
};

describe("createTranslator", () => {
  it("resolves nested keys and interpolates values", () => {
    const { t } = createTranslator(localization, "en");
    expect(t("paywall.title")).toBe("Go Pro");
    expect(t("paywall.cta", { days: 7, price: "$39.99" })).toBe("Start 7-day trial for $39.99");
    expect(t("plain")).toBe("Plain");
  });

  it("keeps unresolved placeholders and unknown keys verbatim", () => {
    const { t } = createTranslator(localization, "en");
    expect(t("paywall.cta", { days: 7 })).toBe("Start 7-day trial for {price}");
    expect(t("missing.key")).toBe("missing.key");
    expect(t("paywall.title.deeper")).toBe("paywall.title.deeper");
    expect(t("paywall")).toBe("paywall");
    expect(t("Literal copy")).toBe("Literal copy");
  });

  it("falls back to the default locale catalog per key", () => {
    const { t } = createTranslator(localization, "de");
    expect(t("paywall.title")).toBe("Hol dir Pro");
    expect(t("paywall.cta", { days: 3, price: "$1" })).toBe("Start 3-day trial for $1");
  });

  it("resolves flat dotted keys", () => {
    const { t } = createTranslator(
      {
        defaultLocale: "en",
        messages: { en: { "sale.title": "A little gift", "sale.cta": "Get {pct} off" } },
      },
      "en",
    );
    expect(t("sale.title")).toBe("A little gift");
    expect(t("sale.cta", { pct: "40%" })).toBe("Get 40% off");
    expect(t("sale")).toBe("sale");
    expect(t("sale.title.deeper")).toBe("sale.title.deeper");
  });

  it("resolves catalogs that mix flat and nested keys", () => {
    const { t } = createTranslator(
      {
        defaultLocale: "en",
        messages: {
          en: {
            sale: { "title.long": "A little gift for you", badge: { text: "New" } },
            "offer.terms": { short: "Cancel anytime" },
            "a.b.c": "Flat",
          },
        },
      },
      "en",
    );
    expect(t("sale.title.long")).toBe("A little gift for you");
    expect(t("sale.badge.text")).toBe("New");
    expect(t("offer.terms.short")).toBe("Cancel anytime");
    expect(t("a.b.c")).toBe("Flat");
    expect(t("sale.title")).toBe("sale.title");
    expect(t("offer.terms")).toBe("offer.terms");
  });

  it("prefers the longest flat key and falls through to a nested one", () => {
    const { t } = createTranslator(
      {
        defaultLocale: "en",
        messages: {
          en: {
            "sale.title": "Flat wins",
            sale: { title: "Nested", cta: "Nested CTA" },
            "promo.cta": { deeper: "Not a string" },
            promo: { cta: "Nested promo" },
          },
        },
      },
      "en",
    );
    expect(t("sale.title")).toBe("Flat wins");
    expect(t("sale.cta")).toBe("Nested CTA");
    expect(t("promo.cta")).toBe("Nested promo");
  });

  it("ignores inherited properties", () => {
    const { t } = createTranslator(localization, "en");
    expect(t("toString")).toBe("toString");
    expect(t("constructor.name")).toBe("constructor.name");
  });

  it("falls back to the default locale per key across shapes", () => {
    const { t } = createTranslator(
      {
        defaultLocale: "en",
        messages: {
          en: { "sale.title": "A little gift", sale: { cta: "Claim" } },
          de: { sale: { title: "Ein kleines Geschenk" } },
        },
      },
      "de",
    );
    expect(t("sale.title")).toBe("Ein kleines Geschenk");
    expect(t("sale.cta")).toBe("Claim");
  });

  it("reports the active locale and the available ones", () => {
    expect(createTranslator(localization, "en").locale).toBe("en");
    expect(createTranslator(localization, "en").locales).toEqual(["en", "de", "pt-BR"]);
    expect(createTranslator(undefined, "en").locales).toEqual(["en"]);
    expect(createTranslator(undefined, "en").t("x.y")).toBe("x.y");
  });
});
