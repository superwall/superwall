import {
  checkoutManagedPaymentsOf,
  checkoutPrepaidCardsOf,
  type SuperwallPrepaidCards,
  type SuperwallProduct,
  type SuperwallRuntimeSnapshot,
} from "@superwall/runtime";
import { presentingPlacement } from "../host/init";
import { asNumber, asString } from "./decode";
import { uuid } from "../uuid";
import type { CheckoutMode } from "../types";

export const allowedDirectivesFor = (mode: CheckoutMode): readonly string[] => {
  switch (mode) {
    case "external":
      return ["redirect"];
    case "applePay":
    case "elements":
      return ["elements", "embedded", "redirect"];
    case "sheet":
      return ["embedded", "redirect"];
  }
};

export type SessionIdentity = {
  appUserId: string;
  aliasId: string | null;
  deviceId: string;
  email: string | null;
};

export const identityOf = (snapshot: SuperwallRuntimeSnapshot): SessionIdentity => {
  const { user, device, params } = snapshot;

  const aliasId = typeof user.aliasId === "string" ? user.aliasId : null;
  const appUserId =
    asString(user.appUserId) ||
    asString(params.app_user_id) ||
    asString(params.user) ||
    asString(params.uid) ||
    asString(device.appUserId) ||
    aliasId ||
    `$SuperwallAlias:${uuid()}`;

  const platform = asString(device.platform).toLowerCase();
  const providedDeviceId = asString(device.deviceId);
  const vendorId = asString(device.vendorId);

  // Android reports a non-UUID vendorId, so its deviceId is the stable one.
  const rawDeviceId = platform === "android" ? providedDeviceId || vendorId : vendorId;
  const deviceIdValue = rawDeviceId || uuid();
  const deviceId = deviceIdValue.startsWith("$SuperwallDevice:")
    ? deviceIdValue
    : `$SuperwallDevice:${deviceIdValue}`;

  const email = typeof user.email === "string" && user.email.length > 0 ? user.email : null;

  return { appUserId, aliasId, deviceId, email };
};

export type SessionBodyOptions = {
  snapshot: SuperwallRuntimeSnapshot;
  product: SuperwallProduct;
  productIdentifier: string;
  mode: CheckoutMode;
  silent: boolean;
  teleportId?: string;
  prepaidCards?: SuperwallPrepaidCards;
};

export const attributionOf = (
  snapshot: SuperwallRuntimeSnapshot,
  { freeTrial = snapshot.introductoryOffer.eligible === true }: { freeTrial?: boolean } = {},
) => {
  const { device, params } = snapshot;
  const placement = presentingPlacement(params);
  const presentation = snapshot.paywall?.presentation;
  return {
    paywall: {
      paywallId: snapshot.paywall?.id ?? "0",
      paywallIdentifier: snapshot.paywall?.identifier ?? "",
      paywallName: snapshot.paywall?.name ?? "",
      paywallUrl: window.location.href,
      paywallProductIds: snapshot.products
        .map((entry) => entry.productId ?? "")
        .filter(Boolean)
        .join(","),
    },
    experiment: {
      experimentId: snapshot.experiment?.experimentId ?? "0",
      variantId: snapshot.experiment?.variantId ?? "0",
    },
    presentment: {
      isFreeTrialAvailable: freeTrial,
      presentedBy: presentation?.presentedBy ?? "placement",
      presentationSourceType: presentation?.sourceType ?? "register",
      presentedByEventName: presentation?.eventName ?? placement.name,
      presentedByEventId: presentation?.eventId ?? placement.eventId,
    },
    placementParams: {
      placementParams: params,
    },
    identity: identityOf(snapshot),
    device: {
      appInstallDate: asString(device.appInstallDate) || undefined,
      publicApiKey: asString(device.publicApiKey),
      platform: asString(device.platform) || "web",
      appVersion: asString(device.appVersion),
      osVersion: asString(device.osVersion),
      deviceModel: asString(device.deviceModel),
      deviceLocale: asString(device.deviceLocale),
      deviceLanguageCode: asString(device.deviceLanguageCode),
      deviceCurrencyCode: asString(device.deviceCurrencyCode),
      deviceCurrencySymbol: asString(device.deviceCurrencySymbol),
      timezoneOffset: asString(device.timezoneOffset),
    },
  };
};

export const USER_ATTRIBUTES_MAX_BYTES = 64 * 1024;

export const teleportUserAttributesOf = (
  user: Record<string, unknown>,
): Record<string, string | number | boolean> | undefined => {
  const entries = Object.entries(user).filter(
    (entry): entry is [string, string | number | boolean] =>
      typeof entry[1] === "string" ||
      typeof entry[1] === "boolean" ||
      (typeof entry[1] === "number" && Number.isFinite(entry[1])),
  );
  if (entries.length === 0) return undefined;
  const attributes = Object.fromEntries(entries);
  const bytes = new TextEncoder().encode(JSON.stringify(attributes)).length;
  if (bytes > USER_ATTRIBUTES_MAX_BYTES) {
    console.warn(
      `The user attributes are ${bytes} bytes, over the ${USER_ATTRIBUTES_MAX_BYTES}-byte limit; creating the teleport without them.`,
    );
    return undefined;
  }
  return attributes;
};

export const productContextOf = (product: SuperwallProduct, productIdentifier: string) => {
  const variables = product.variables;
  return {
    identifier: productIdentifier,
    currencyCode: variables.currencyCode || "USD",
    currencySymbol: variables.currencySymbol || "$",
    dailyPrice: variables.dailyPrice || "",
    weeklyPrice: variables.weeklyPrice || "",
    monthlyPrice: variables.monthlyPrice || "",
    yearlyPrice: variables.yearlyPrice || "",
    languageCode: variables.languageCode || "",
    locale: variables.locale || "",
    localizedPeriod: variables.localizedPeriod || "",
    period: variables.period || "",
    periodAlt: variables.periodAlt || "",
    periodDays: asNumber(variables.periodDays),
    periodWeeks: asNumber(variables.periodWeeks),
    periodMonths: asNumber(variables.periodMonths),
    periodYears: asNumber(variables.periodYears),
    periodly: variables.periodly || "",
    price: variables.price || "",
    rawPrice: asNumber(variables.rawPrice),
    rawTrialPeriodPrice: asNumber(variables.rawTrialPeriodPrice),
    trialPeriodDailyPrice: variables.trialPeriodDailyPrice || "",
    trialPeriodWeeklyPrice: variables.trialPeriodWeeklyPrice || "",
    trialPeriodMonthlyPrice: variables.trialPeriodMonthlyPrice || "",
    trialPeriodYearlyPrice: variables.trialPeriodYearlyPrice || "",
    trialPeriodPrice: variables.trialPeriodPrice || "",
    trialPeriodDays: asNumber(variables.trialPeriodDays),
    trialPeriodWeeks: asNumber(variables.trialPeriodWeeks),
    trialPeriodMonths: asNumber(variables.trialPeriodMonths),
    trialPeriodYears: asNumber(variables.trialPeriodYears),
    trialPeriodEndDate: variables.trialPeriodEndDate || "",
    trialPeriodText: variables.trialPeriodText || "",
  };
};

export const checkoutContextOf = (
  snapshot: SuperwallRuntimeSnapshot,
  product: SuperwallProduct,
  productIdentifier: string,
) => ({
  ...attributionOf(snapshot),
  product: productContextOf(product, productIdentifier),
});

export const sessionBody = ({
  snapshot,
  product,
  productIdentifier,
  mode,
  silent,
  teleportId,
  prepaidCards = checkoutPrepaidCardsOf(snapshot.config?.checkout),
}: SessionBodyOptions) => {
  const { user } = snapshot;
  const managedPayments = checkoutManagedPaymentsOf(snapshot.config?.checkout);

  return {
    currencyCode: "USD",
    store: "stripe",
    productIdentifier,
    allowedCheckoutDirectives:
      teleportId === undefined
        ? allowedDirectivesFor(mode)
        : allowedDirectivesFor(mode).filter((directive) => directive !== "redirect"),
    shouldRespectIsFreeTrialAvailable: false,
    isPrefetch: silent,
    deferElementsIntentCreation: mode === "applePay" || mode === "elements",
    ...(teleportId === undefined ? {} : { teleportId }),
    context: {
      ...attributionOf(snapshot),
      ...(managedPayments === undefined ? {} : { paywallManagedPaymentsOverride: managedPayments }),
      ...(prepaidCards === "block" ? { blockPrepaidCards: true } : {}),
      product: productContextOf(product, productIdentifier),
    },
    ...(typeof user.stripe_customer_id === "string" && user.stripe_customer_id.length > 0
      ? { stripeCustomerId: user.stripe_customer_id }
      : {}),
  };
};
