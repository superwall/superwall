import type { HostProduct } from "@superwall/host";

export type SheetTrial = {
  days: number;
  free: boolean;
  price?: string;
};

export type SheetQuote = {
  name: string;
  productName?: string;
  price?: string;
  period?: string;
  periodly?: string;
  today?: string;
  trial?: SheetTrial;
  renewsOn?: Date;
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const number = (value: unknown): number | undefined => {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
};

const titled = (reference: string): string =>
  reference
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

const zeroIn = (currency: string | undefined): string | undefined => {
  if (currency === undefined) return undefined;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(0);
  } catch {
    return undefined;
  }
};

export const quoteFor = (product: HostProduct, now: Date = new Date()): SheetQuote => {
  const variables = product.variables;
  const price = text(variables.price);
  const period = text(variables.period);
  const periodly = text(variables.periodly);
  const days = number(variables.trialPeriodDays);
  const trialRaw = number(variables.rawTrialPeriodPrice);
  const trialPrice = text(variables.trialPeriodPrice);
  const productName = text(variables.localizedName) ?? text(variables.name);
  const name = productName ?? titled(product.reference);
  const trial: SheetTrial | undefined =
    days !== undefined && days > 0
      ? trialRaw === 0 || trialPrice === undefined
        ? { days, free: true }
        : { days, free: false, price: trialPrice }
      : undefined;
  const today =
    trial === undefined ? price : trial.free ? zeroIn(text(variables.currencyCode)) : trial.price;
  const renewsOn =
    trial === undefined ? undefined : new Date(now.getTime() + trial.days * 86_400_000);
  return {
    name,
    ...(productName === undefined ? {} : { productName }),
    ...(price === undefined ? {} : { price }),
    ...(period === undefined ? {} : { period }),
    ...(periodly === undefined ? {} : { periodly }),
    ...(today === undefined ? {} : { today }),
    ...(trial === undefined ? {} : { trial }),
    ...(renewsOn === undefined ? {} : { renewsOn }),
  };
};

export const trialLength = (days: number): string => {
  if (days % 365 === 0) return `${days / 365}-year`;
  if (days % 30 === 0) return `${days / 30}-month`;
  if (days % 7 === 0) return `${days / 7}-week`;
  return `${days}-day`;
};

export const trialDays = (days: number): string => (days === 1 ? "1 day" : `${days} days`);

export const recurring = (quote: SheetQuote): string | undefined =>
  quote.price === undefined
    ? undefined
    : quote.period === undefined
      ? quote.price
      : `${quote.price} per ${quote.period}`;

export const longDate = (date: Date): string =>
  date.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric" });
