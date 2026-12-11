import { describe, expect, it } from "vitest";
import { paymentDomainWarning, simulatedPaymentDomains } from "../../src/lib/paymentDomains";

describe("paymentDomainWarning", () => {
  it("says nothing when nobody checked, or for a sheet off Stripe's domains", () => {
    expect(paymentDomainWarning(undefined, "applePay")).toBeUndefined();
    expect(paymentDomainWarning({ unreachable: "down" }, "appStore")).toBeUndefined();
  });

  it("never reads a failed check as set up", () => {
    expect(paymentDomainWarning({ unreachable: "404 Not Found" }, "embedded")).toBe(
      "Couldn't check this app's Stripe payment domains (404 Not Found), so Apple Pay and the payment sheet may not work on a device.",
    );
  });

  it("tells a hosted checkout that missing domains don't stop it", () => {
    expect(paymentDomainWarning({ unreachable: "down" }, "hosted")).toMatch(/Couldn't check/);
    expect(paymentDomainWarning({ stripe: "not_configured" }, "hosted")).toMatch(/no Stripe keys/);
    expect(
      paymentDomainWarning(
        {
          stripe: "configured",
          domains: [{ domain: "b.superwall.app", livemode: true, ready: false }],
        },
        "hosted",
      ),
    ).toMatch(/b\.superwall\.app \(live\).*hosted page, which doesn't need it/);
  });

  it("names an app without Stripe keys", () => {
    expect(paymentDomainWarning({ stripe: "not_configured" }, "applePay")).toMatch(
      /no Stripe keys/,
    );
  });

  it("names every domain that is not ready, with its environment and reason", () => {
    expect(
      paymentDomainWarning(
        {
          stripe: "configured",
          domains: [
            { domain: "a.superwall.app", livemode: true, ready: true },
            { domain: "b.superwall.app", livemode: true, ready: false, reason: "not registered" },
            { domain: "user-content.superwalleditor.com", livemode: false, ready: false },
          ],
        },
        "applePay",
      ),
    ).toBe(
      "Not set up as a Stripe payment domain: b.superwall.app (live: not registered), user-content.superwalleditor.com (test). Apple Pay won't show there and the payment sheet may not load.",
    );
  });

  it("says nothing when every domain is ready", () => {
    expect(
      paymentDomainWarning(
        {
          stripe: "configured",
          domains: [{ domain: "a.superwall.app", livemode: true, ready: true }],
        },
        "embedded",
      ),
    ).toBeUndefined();
  });
});

describe("simulatedPaymentDomains", () => {
  const fromApp = { stripe: "not_configured" } as const;

  it("keeps what the app said unless a state is picked", () => {
    expect(simulatedPaymentDomains("app", fromApp)).toBe(fromApp);
    expect(simulatedPaymentDomains("app", undefined)).toBeUndefined();
  });

  it("stands in for every state Stripe can report, each with its own warning", () => {
    expect(
      paymentDomainWarning(simulatedPaymentDomains("ready", fromApp), "applePay"),
    ).toBeUndefined();
    expect(paymentDomainWarning(simulatedPaymentDomains("missing", undefined), "applePay")).toBe(
      "Not set up as a Stripe payment domain: app.superwall.app (test: not registered). Apple Pay won't show there and the payment sheet may not load.",
    );
    expect(paymentDomainWarning(simulatedPaymentDomains("no_keys", undefined), "embedded")).toMatch(
      /no Stripe keys/,
    );
    expect(
      paymentDomainWarning(simulatedPaymentDomains("unchecked", undefined), "embedded"),
    ).toMatch(/Couldn't check .*\(HTTP 500\)/);
  });
});
