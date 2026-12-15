import type { StripeExpressCheckoutElementOptions } from "@stripe/stripe-js";
import type { SubscriptionDetails } from "../types";

export type ApplePayOption = NonNullable<StripeExpressCheckoutElementOptions["applePay"]>;
type ApplePayRecurringPaymentRequest = NonNullable<
  Extract<ApplePayOption, { recurringPaymentRequest: object }>["recurringPaymentRequest"]
>;
type ApplePayIntervalUnit = NonNullable<
  ApplePayRecurringPaymentRequest["regularBilling"]["recurringPaymentIntervalUnit"]
>;

export type ApplePayLineItem = {
  label: string;
  amount: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

const toApplePayInterval = (
  details: SubscriptionDetails,
): { unit: ApplePayIntervalUnit; count: number } => {
  const intervalCount = details.intervalCount || 1;
  if (details.interval === "week") return { unit: "day", count: intervalCount * 7 };
  return { unit: details.interval, count: intervalCount };
};

const paymentDescriptionOf = (details: SubscriptionDetails): string => {
  const intervalCount = details.intervalCount || 1;
  if (details.interval === "week") {
    return intervalCount === 1 ? "Subscribe weekly" : `Subscribe every ${intervalCount} weeks`;
  }
  return intervalCount > 1
    ? `Subscribe every ${intervalCount} ${details.interval}s`
    : `Subscribe ${details.interval}ly`;
};

const recurringAmountOf = (details: SubscriptionDetails): number =>
  details.discount?.duration === "forever" && typeof details.discountedAmount === "number"
    ? details.discountedAmount
    : details.amount;

const PERIODS: ReadonlyArray<{ days: number; name: string }> = [
  { days: 365, name: "Year" },
  { days: 30, name: "Month" },
  { days: 7, name: "Week" },
];

const introPeriodOf = (trialDays: number): string => {
  const period = PERIODS.find(({ days }) => trialDays % days === 0);
  return period ? `${trialDays / period.days}-${period.name}` : `${trialDays}-Day`;
};

const hasTrial = (
  details: SubscriptionDetails,
): details is SubscriptionDetails & {
  trialPeriodDays: number;
} => typeof details.trialPeriodDays === "number" && details.trialPeriodDays > 0;

/**
 * The `applePay` option for Stripe's PaymentRequest.
 *
 * A free trial is a zero-amount `trialBilling` line whose interval spans the
 * whole trial, so the sheet shows one free period. A paid intro offer has no
 * `trialBilling` line: its price is a plain display item (see
 * `buildApplePayLineItems`). Either way `regularBilling` starts when the trial
 * or intro ends. `dueNow` is the amount the sheet charges now.
 */
export const buildApplePayConfig = (
  details: SubscriptionDetails,
  managementURL: string,
  dueNow: number,
  now: Date = new Date(),
): ApplePayOption => {
  const label = details.productName || "Subscribe";
  const { unit, count } = toApplePayInterval(details);

  const regularBilling = {
    label,
    amount: recurringAmountOf(details),
    recurringPaymentIntervalUnit: unit,
    recurringPaymentIntervalCount: count,
  };

  if (!hasTrial(details)) {
    return {
      recurringPaymentRequest: {
        paymentDescription: paymentDescriptionOf(details),
        managementURL,
        regularBilling,
      },
    };
  }

  const trialDays = details.trialPeriodDays;
  const trialEndDate = new Date(now.getTime() + trialDays * DAY_MS);

  return {
    recurringPaymentRequest: {
      paymentDescription: paymentDescriptionOf(details),
      managementURL,
      ...(dueNow === 0
        ? {
            trialBilling: {
              label: `${introPeriodOf(trialDays)} Free Trial`,
              amount: 0,
              recurringPaymentIntervalUnit: "day" as const,
              recurringPaymentIntervalCount: trialDays,
              recurringPaymentEndDate: trialEndDate,
            },
          }
        : {}),
      regularBilling: { ...regularBilling, recurringPaymentStartDate: trialEndDate },
    },
  };
};

/**
 * Line items that explain the sheet total. A paid intro offer is one line with
 * its price and period. A promotion code without a trial is the product at full
 * price and the code as a negative amount. Nothing otherwise: no code, or a
 * free trial, where the discount lands on a later invoice.
 */
export const buildApplePayLineItems = (
  details: SubscriptionDetails,
  dueNow: number,
): ApplePayLineItem[] | undefined => {
  if (hasTrial(details)) {
    if (dueNow === 0) return undefined;
    return [{ label: `${introPeriodOf(details.trialPeriodDays)} Intro Offer`, amount: dueNow }];
  }
  const { amount, discountedAmount, discount } = details;
  if (!discount?.code || typeof discountedAmount !== "number") return undefined;
  if (discountedAmount >= amount) return undefined;

  return [
    { label: details.productName || "Subscribe", amount },
    { label: `Code ${discount.code}`, amount: discountedAmount - amount },
  ];
};
