export type ProductStore = "app_store" | "play_store" | "stripe" | "custom";

export type ProductPrice = {
  /** The price in the currency's smallest unit: `999` is $9.99, `1200` is ¥1200. */
  amount: number;
  /** The ISO 4217 currency code, such as `"USD"`. */
  currency: string;
};

export type ProductSubscription = {
  period: "day" | "week" | "month" | "year";
  /** How many periods one renewal covers. Default: `1`. */
  periodCount?: number;
  /** The free trial, in days. Default: no trial. */
  trialDays?: number;
};

export type ProductDefinition = {
  /**
   * The product's identifier in its store: the App Store or Google Play
   * product ID, or a Stripe price as `test:price_…` or `live:price_…`.
   */
  identifier: string;
  store: ProductStore;
  /** What the product is called on Superwall. Default: the identifier. */
  name?: string;
  /**
   * The price Superwall shows before the store reports one. Default: none,
   * which a Stripe product takes from its price.
   */
  price?: ProductPrice;
  /** The renewal terms. Default: none, a one-time purchase. */
  subscription?: ProductSubscription;
  /**
   * The entitlements buying the product grants, by identifier. Each one is
   * created on Superwall the first time a product names it.
   */
  entitlements: readonly string[];
};

export const defineProduct = <TDefinition extends ProductDefinition>(
  definition: TDefinition,
): TDefinition => definition;
