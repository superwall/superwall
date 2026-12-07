import { describe, expect, it } from "vitest";
import {
  longDate,
  quoteFor,
  recurring,
  trialDays,
  trialLength,
} from "../../../src/components/sheets/quote";

const NOW = new Date("2026-12-04T12:00:00Z");

const product = (variables: Record<string, unknown>, reference = "pro_annual") => ({
  reference,
  productId: "pro_5999_year",
  variables,
});

const ANNUAL = { price: "$59.99", period: "year", periodly: "yearly", currencyCode: "USD" };

describe("quoteFor", () => {
  it("charges the price today when there is no trial", () => {
    expect(quoteFor(product(ANNUAL), NOW)).toEqual({
      name: "Pro Annual",
      price: "$59.99",
      period: "year",
      periodly: "yearly",
      today: "$59.99",
    });
  });

  it("charges nothing today during a free trial and renews when it ends", () => {
    const quote = quoteFor(
      product({ ...ANNUAL, trialPeriodDays: 7, rawTrialPeriodPrice: 0, trialPeriodPrice: "$0.00" }),
      NOW,
    );
    expect(quote.today).toBe("$0.00");
    expect(quote.trial).toEqual({ days: 7, free: true });
    expect(quote.renewsOn?.toISOString()).toBe("2026-12-11T12:00:00.000Z");
  });

  it("charges the intro price today during a paid trial", () => {
    const quote = quoteFor(
      product({
        ...ANNUAL,
        trialPeriodDays: 3,
        rawTrialPeriodPrice: 3.49,
        trialPeriodPrice: "$3.49",
      }),
      NOW,
    );
    expect(quote.today).toBe("$3.49");
    expect(quote.trial).toEqual({ days: 3, free: false, price: "$3.49" });
  });

  it("reads a trial with no trial price as free", () => {
    expect(quoteFor(product({ ...ANNUAL, trialPeriodDays: 3 }), NOW).trial).toEqual({
      days: 3,
      free: true,
    });
  });

  it("names nothing it cannot price", () => {
    expect(quoteFor(product({ trialPeriodDays: 3 }), NOW)).toEqual({
      name: "Pro Annual",
      trial: { days: 3, free: true },
      renewsOn: new Date("2026-12-07T12:00:00Z"),
    });
    expect(
      quoteFor(product({ ...ANNUAL, currencyCode: "NOPE", trialPeriodDays: 3 }), NOW).today,
    ).toBe(undefined);
  });

  it("prefers the store's product name over the reference", () => {
    expect(quoteFor(product({ localizedName: "Pro Yearly" }), NOW).name).toBe("Pro Yearly");
    expect(quoteFor(product({ name: "Pro" }), NOW)).toMatchObject({
      name: "Pro",
      productName: "Pro",
    });
    const unnamed = quoteFor(product({}, "annual-plan_v2"), NOW);
    expect(unnamed.name).toBe("Annual Plan V2");
    expect(unnamed.productName).toBeUndefined();
  });
});

describe("quote wording", () => {
  it("says a trial's length the way the App Store does", () => {
    expect(trialLength(3)).toBe("3-day");
    expect(trialLength(7)).toBe("1-week");
    expect(trialLength(14)).toBe("2-week");
    expect(trialLength(30)).toBe("1-month");
    expect(trialLength(365)).toBe("1-year");
  });

  it("counts trial days the way Apple Pay does", () => {
    expect(trialDays(1)).toBe("1 day");
    expect(trialDays(7)).toBe("7 days");
  });

  it("says the recurring price per period", () => {
    expect(recurring({ name: "x", price: "$9.99", period: "month" })).toBe("$9.99 per month");
    expect(recurring({ name: "x", price: "$9.99" })).toBe("$9.99");
    expect(recurring({ name: "x" })).toBeUndefined();
  });

  it("writes dates in full", () => {
    expect(longDate(new Date(2026, 11, 11))).toBe("December 11, 2026");
  });
});
