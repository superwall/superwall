import { describe, expect, it } from "vitest";
import { paymentDomainWarning } from "../../src/lib/paymentDomains";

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

  it("tells an external checkout only what reaches it: no keys or no answer, never the domains", () => {
    expect(paymentDomainWarning({ unreachable: "down" }, "external")).toMatch(/Couldn't check/);
    expect(paymentDomainWarning({ stripe: "not_configured" }, "external")).toMatch(
      /no Stripe keys/,
    );
    expect(
      paymentDomainWarning(
        {
          stripe: "configured",
          domains: [{ domain: "b.superwall.app", livemode: true, ready: false }],
        },
        "external",
      ),
    ).toBeUndefined();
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
