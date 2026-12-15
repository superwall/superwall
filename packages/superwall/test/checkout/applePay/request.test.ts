import { describe, expect, it } from "vitest";
import {
  buildApplePayConfig,
  buildApplePayLineItems,
} from "../../../src/checkout/applePay/request";
import type { SubscriptionDetails } from "../../../src/checkout/types";

const NOW = new Date("2026-09-03T12:00:00.000Z");
const MANAGE = "https://example.superwall.app/manage";

const monthly: SubscriptionDetails = {
  amount: 499,
  currency: "usd",
  interval: "month",
  intervalCount: 1,
  productName: "Premium",
};

const discount = { code: "SAVE20", promotionCodeId: "promo_1", couponId: "c_1" };

describe("buildApplePayConfig", () => {
  it("describes a plain subscription as a recurring payment", () => {
    expect(buildApplePayConfig(monthly, MANAGE, 499, NOW)).toEqual({
      recurringPaymentRequest: {
        paymentDescription: "Subscribe monthly",
        managementURL: MANAGE,
        regularBilling: {
          label: "Premium",
          amount: 499,
          recurringPaymentIntervalUnit: "month",
          recurringPaymentIntervalCount: 1,
        },
      },
    });
  });

  it("expresses weekly plans in days because Apple Pay has no week unit", () => {
    const config = buildApplePayConfig(
      { ...monthly, interval: "week", intervalCount: 2 },
      MANAGE,
      499,
      NOW,
    );
    expect(config.recurringPaymentRequest?.paymentDescription).toBe("Subscribe every 2 weeks");
    expect(config.recurringPaymentRequest?.regularBilling).toMatchObject({
      recurringPaymentIntervalUnit: "day",
      recurringPaymentIntervalCount: 14,
    });
  });

  it("models a free trial as a zero-amount trial line followed by regular billing", () => {
    const trialEnd = new Date("2026-09-10T12:00:00.000Z");
    expect(
      buildApplePayConfig({ ...monthly, trialPeriodDays: 7, amountDueNow: 0 }, MANAGE, 0, NOW),
    ).toEqual({
      recurringPaymentRequest: {
        paymentDescription: "Subscribe monthly",
        managementURL: MANAGE,
        trialBilling: {
          label: "1-Week Free Trial",
          amount: 0,
          recurringPaymentIntervalUnit: "day",
          recurringPaymentIntervalCount: 7,
          recurringPaymentEndDate: trialEnd,
        },
        regularBilling: {
          label: "Premium",
          amount: 499,
          recurringPaymentIntervalUnit: "month",
          recurringPaymentIntervalCount: 1,
          recurringPaymentStartDate: trialEnd,
        },
      },
    });
  });

  it("leaves the trial line out for a paid intro offer and starts billing when it ends", () => {
    const config = buildApplePayConfig(
      { ...monthly, amount: 19900, interval: "year", amountDueNow: 14900, trialPeriodDays: 365 },
      MANAGE,
      14900,
      NOW,
    );
    expect(config.recurringPaymentRequest?.trialBilling).toBeUndefined();
    expect(config.recurringPaymentRequest?.regularBilling).toEqual({
      label: "Premium",
      amount: 19900,
      recurringPaymentIntervalUnit: "year",
      recurringPaymentIntervalCount: 1,
      recurringPaymentStartDate: new Date("2027-09-03T12:00:00.000Z"),
    });
  });

  it("uses the discounted recurring amount only for forever coupons", () => {
    const forever = buildApplePayConfig(
      { ...monthly, discountedAmount: 399, discount: { ...discount, duration: "forever" } },
      MANAGE,
      499,
      NOW,
    );
    const once = buildApplePayConfig(
      { ...monthly, discountedAmount: 399, discount: { ...discount, duration: "once" } },
      MANAGE,
      499,
      NOW,
    );
    expect(forever.recurringPaymentRequest?.regularBilling.amount).toBe(399);
    expect(once.recurringPaymentRequest?.regularBilling.amount).toBe(499);
  });

  it("falls back to a generic label without a product name", () => {
    const config = buildApplePayConfig({ ...monthly, productName: undefined }, MANAGE, 499, NOW);
    expect(config.recurringPaymentRequest?.regularBilling.label).toBe("Subscribe");
  });
});

describe("buildApplePayLineItems", () => {
  it("returns nothing without a promotion code", () => {
    expect(buildApplePayLineItems(monthly, 499)).toBeUndefined();
  });

  it("explains a discounted total with the full price and a negative code line", () => {
    expect(
      buildApplePayLineItems(
        {
          ...monthly,
          amountDueNow: 399,
          discountedAmount: 399,
          discount: { ...discount, duration: "once" },
        },
        399,
      ),
    ).toEqual([
      { label: "Premium", amount: 499 },
      { label: "Code SAVE20", amount: -100 },
    ]);
  });

  it("returns nothing on free trials, where the discount lands on a later invoice", () => {
    expect(
      buildApplePayLineItems(
        { ...monthly, trialPeriodDays: 7, amountDueNow: 0, discountedAmount: 399, discount },
        0,
      ),
    ).toBeUndefined();
  });

  it("shows a paid intro offer as one plain price line", () => {
    expect(
      buildApplePayLineItems(
        { ...monthly, amount: 19900, interval: "year", amountDueNow: 14900, trialPeriodDays: 365 },
        14900,
      ),
    ).toEqual([{ label: "1-Year Intro Offer", amount: 14900 }]);
  });

  it("returns nothing when the code does not lower the price", () => {
    expect(
      buildApplePayLineItems({ ...monthly, discountedAmount: 499, discount }, 499),
    ).toBeUndefined();
  });
});

describe("buildApplePayConfig interval wording", () => {
  it("names multi-month and single-week plans", () => {
    expect(
      buildApplePayConfig({ ...monthly, intervalCount: 3 }, MANAGE, 499, NOW)
        .recurringPaymentRequest?.paymentDescription,
    ).toBe("Subscribe every 3 months");
    expect(
      buildApplePayConfig({ ...monthly, interval: "week", intervalCount: 1 }, MANAGE, 499, NOW)
        .recurringPaymentRequest?.paymentDescription,
    ).toBe("Subscribe weekly");
  });

  it("treats a zero interval count as one", () => {
    const config = buildApplePayConfig({ ...monthly, intervalCount: 0 }, MANAGE, 499, NOW);
    expect(config.recurringPaymentRequest?.paymentDescription).toBe("Subscribe monthly");
    expect(config.recurringPaymentRequest?.regularBilling.recurringPaymentIntervalCount).toBe(1);
  });

  it("decides free or paid from the amount due now, not from amountDueNow", () => {
    const config = buildApplePayConfig({ ...monthly, trialPeriodDays: 7 }, MANAGE, 499, NOW);
    expect(config.recurringPaymentRequest?.trialBilling).toBeUndefined();
    expect(buildApplePayLineItems({ ...monthly, trialPeriodDays: 7 }, 499)).toEqual([
      { label: "1-Week Intro Offer", amount: 499 },
    ]);
  });
});

describe("buildApplePayLineItems labels", () => {
  it("falls back to a generic product label", () => {
    expect(
      buildApplePayLineItems(
        {
          ...monthly,
          productName: undefined,
          discountedAmount: 399,
          discount,
        },
        399,
      )?.[0],
    ).toEqual({ label: "Subscribe", amount: 499 });
  });
});
