import type { PaymentDomains } from "./contract";
import type { PurchaseCheckout } from "./purchaseSheet";

const ON_STRIPE: ReadonlySet<PurchaseCheckout> = new Set(["applePay", "embedded", "hosted"]);
const ON_STRIPE_DOMAINS: ReadonlySet<PurchaseCheckout> = new Set(["applePay", "embedded"]);

const environment = (livemode: boolean) => (livemode ? "live" : "test");

export const paymentDomainWarning = (
  domains: PaymentDomains | undefined,
  kind: PurchaseCheckout,
): string | undefined => {
  if (domains === undefined || !ON_STRIPE.has(kind)) return undefined;
  if ("unreachable" in domains) {
    return `Couldn't check this app's Stripe payment domains (${domains.unreachable}), so Apple Pay and the payment sheet may not work on a device.`;
  }
  if (domains.stripe === "not_configured") {
    return "This app has no Stripe keys, so a Stripe purchase fails on a device.";
  }
  const missing = domains.domains.filter((domain) => !domain.ready);
  if (missing.length === 0) return undefined;
  const named = missing
    .map(
      (domain) =>
        `${domain.domain} (${environment(domain.livemode)}${domain.reason === undefined ? "" : `: ${domain.reason}`})`,
    )
    .join(", ");
  if (!ON_STRIPE_DOMAINS.has(kind)) {
    return `Not set up as a Stripe payment domain: ${named}. This purchase opens Stripe's hosted page, which doesn't need it; a paywall that takes payment itself (checkout "sheet" or "applePay") does.`;
  }
  return `Not set up as a Stripe payment domain: ${named}. Apple Pay won't show there and the payment sheet may not load.`;
};

export type PaymentDomainSetting = "app" | "ready" | "missing" | "no_keys" | "unchecked";

const SIMULATED_DOMAIN = "app.superwall.app";

export const simulatedPaymentDomains = (
  setting: PaymentDomainSetting,
  fromApp: PaymentDomains | undefined,
): PaymentDomains | undefined => {
  switch (setting) {
    case "app":
      return fromApp;
    case "ready":
      return {
        stripe: "configured",
        domains: [{ domain: SIMULATED_DOMAIN, livemode: false, ready: true }],
      };
    case "missing":
      return {
        stripe: "configured",
        domains: [
          { domain: SIMULATED_DOMAIN, livemode: false, ready: false, reason: "not registered" },
        ],
      };
    case "no_keys":
      return { stripe: "not_configured" };
    case "unchecked":
      return { unreachable: "HTTP 500" };
  }
};
