import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("keeps dynamic hosted checkout when the snapshot omits Teleport and payment UI", async () => {
  vi.stubGlobal("__SW_TELEPORT_ENABLED__", false);
  vi.stubGlobal("__SW_PAYMENT_UI_ENABLED__", false);
  const { configuredTeleportFor } = await import("../../src/checkout/teleport/flow");
  const { purchaseOnWeb } = await import("../../src/checkout/flow");
  const { createSuperwallSession } = await import("@superwall/runtime");
  expect(configuredTeleportFor).toBeUndefined();
  const paywall = createSuperwallSession({
    variables: {
      device: { publicApiKey: "pk_test", platform: "ios" },
      products: [{ annual: { identifier: "live:price_override" } }],
    },
    config: { products: { annual: "live:price_override" } },
    inlineProducts: { annual: { price: "$12" } },
  });
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      checkoutContextId: "ctx",
      directive: { directive: "redirect", checkoutSessionId: "session", checkoutUrl: "#hosted" },
    }),
  );
  vi.stubGlobal("fetch", request);
  const result = await purchaseOnWeb(paywall, "annual", "applePay");
  expect(request).toHaveBeenCalledOnce();
  expect(JSON.parse(String(request.mock.calls[0]?.[1].body))).toMatchObject({
    allowedCheckoutDirectives: ["redirect"],
    productIdentifier: "live:price_override",
  });
  expect(window.location.hash).toBe("#hosted");
  expect(result.status).toBe("abandoned");
});
