import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePaymentDomains, readPaymentDomains } from "@/core/paywalls/studio/paymentDomains";

test("a domain is ready only when Stripe has it enabled with Apple Pay active", () => {
  assert.deepEqual(
    decodePaymentDomains({
      stripe: "configured",
      domains: [
        { domain: "a.superwall.app", livemode: false, enabled: true, apple_pay: "active" },
        {
          domain: "user-content.superwalleditor.com",
          livemode: true,
          enabled: true,
          apple_pay: "inactive",
          reason: "Apple has not verified it",
        },
        { domain: "b.superwall.app", enabled: false, reason: "" },
      ],
    }),
    {
      stripe: "configured",
      domains: [
        { domain: "a.superwall.app", livemode: false, ready: true },
        {
          domain: "user-content.superwalleditor.com",
          livemode: true,
          ready: false,
          reason: "Apple has not verified it",
        },
        { domain: "b.superwall.app", livemode: false, ready: false },
      ],
    },
  );
});

test("an app without Stripe keys says so", () => {
  assert.deepEqual(decodePaymentDomains({ stripe: "not_configured" }), {
    stripe: "not_configured",
  });
});

test("an answer it cannot read is a failed check, never set up", () => {
  assert.ok("unreachable" in decodePaymentDomains(null));
  assert.ok("unreachable" in decodePaymentDomains({ stripe: "configured" }));
  assert.ok("unreachable" in decodePaymentDomains({ stripe: "configured", domains: [{}] }));
});

test("a request that fails is a failed check with its reason", async () => {
  const failing = { get: () => Promise.reject(new Error("404 Not Found")) };
  assert.deepEqual(await readPaymentDomains(failing, "42"), {
    unreachable: "404 Not Found",
  });
  const throwing = { get: () => Promise.reject("down") };
  assert.deepEqual(await readPaymentDomains(throwing, "42"), { unreachable: "down" });
});

test("it asks for the app's domains", async () => {
  const asked: string[] = [];
  const api = {
    get: (path: string) => {
      asked.push(path);
      return Promise.resolve({ stripe: "not_configured" });
    },
  };
  await readPaymentDomains(api, "4 2");
  assert.deepEqual(asked, ["/v2/stripe/payment-method-domains?application_id=4%202"]);
});
