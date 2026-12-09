export type PaymentDomain = {
  domain: string;
  livemode: boolean;
  ready: boolean;
  reason?: string;
};

export type PaymentDomains =
  | { stripe: "configured"; domains: PaymentDomain[] }
  | { stripe: "not_configured" }
  | { unreachable: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const domainOf = (value: unknown): PaymentDomain | undefined => {
  if (!isRecord(value) || typeof value.domain !== "string" || value.domain === "") return undefined;
  const ready = value.enabled === true && value.apple_pay === "active";
  return {
    domain: value.domain,
    livemode: value.livemode === true,
    ready,
    ...(!ready && typeof value.reason === "string" && value.reason !== ""
      ? { reason: value.reason }
      : {}),
  };
};

export const decodePaymentDomains = (body: unknown): PaymentDomains => {
  if (!isRecord(body)) return { unreachable: "the answer was not an object" };
  if (body.stripe === "not_configured") return { stripe: "not_configured" };
  if (body.stripe !== "configured" || !Array.isArray(body.domains)) {
    return { unreachable: "the answer did not list the domains" };
  }
  const domains = body.domains.map(domainOf);
  if (domains.some((domain) => domain === undefined)) {
    return { unreachable: "a domain in the answer was malformed" };
  }
  return { stripe: "configured", domains: domains as PaymentDomain[] };
};

export const readPaymentDomains = (
  client: { get: (path: string) => Promise<unknown> },
  applicationId: string,
): Promise<PaymentDomains> =>
  client
    .get(`/v2/stripe/payment-method-domains?application_id=${encodeURIComponent(applicationId)}`)
    .then(decodePaymentDomains)
    .catch((error: unknown) => ({
      unreachable: error instanceof Error ? error.message : String(error),
    }));
