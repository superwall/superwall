import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SuperwallCheckoutConfig, TOutgoingMessage } from "@superwall/runtime";
import type { SuperwallHost } from "../../src/host";

const host = vi.hoisted(() => ({ current: "studio" as SuperwallHost }));

vi.mock("../../src/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/host")>()),
  hostOf: () => host.current,
}));

const { usePurchase, useSuperwallSession } = await import("../../src/hooks");
const { sessionsFor } = await import("../../src/checkout/flow");
const { teleportFor } = await import("../../src/checkout/teleport/flow");
const { flush, renderWithProvider, testConfig } = await import("../helpers");

const products = [
  { reference: "stripe", productId: "test:price_1:no-trial" },
  { reference: "custom", productId: "custom|pro_annual" },
];

const renderInStudio = async (
  checkout: SuperwallCheckoutConfig,
  purchase = "completed" as const,
  extra: Partial<typeof testConfig> = {},
) => {
  const messages: TOutgoingMessage[] = [];
  const rendered = renderWithProvider(
    () => ({ session: useSuperwallSession(), purchase: usePurchase() }),
    {
      config: { ...testConfig, checkout, ...extra },
      host: {
        products,
        device: { platform: "iOS", publicApiKey: "pk_test" },
        purchase,
        onOutgoing: (message) => messages.push(message),
      },
    },
  );
  await flush();
  return { ...rendered, messages };
};

const buy = async (
  result: { current: { purchase: ReturnType<typeof usePurchase> } },
  reference: string,
) => {
  let outcome: { status: string } | undefined;
  await act(async () => {
    const pending = result.current.purchase.purchase(reference);
    await flush();
    outcome = await pending;
  });
  return outcome;
};

afterEach(() => {
  host.current = "studio";
  vi.restoreAllMocks();
});

describe("usePurchase under the studio host", () => {
  it.each<SuperwallCheckoutConfig>(["applePay", "sheet", "elements", "external"])(
    "hands a Stripe purchase to the host in %s mode instead of opening Stripe",
    async (checkout) => {
      const { result, messages } = await renderInStudio(checkout);
      const begin = vi.spyOn(sessionsFor(result.current.session), "begin");

      const outcome = await buy(result, "stripe");

      expect(begin).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({ status: "completed" });
      expect(messages.map((message) => message.event_name)).toContain("purchase");
      expect(messages.map((message) => message.event_name)).not.toContain("initiate_web_checkout");
    },
  );

  it("starts no teleport for a Stripe purchase when the paywall has none", async () => {
    const { result, messages } = await renderInStudio("applePay");
    const teleporter = teleportFor(result.current.session);
    if (teleporter.kind !== "app") throw new Error("a paywall in an app has the app's teleporter");
    const begin = vi.spyOn(teleporter, "begin");

    await buy(result, "stripe");

    expect(begin).not.toHaveBeenCalled();
    expect(messages.map((message) => message.event_name)).toContain("purchase");
  });

  it("teleports a Stripe purchase through the studio teleporter when the paywall has one", async () => {
    const { result, messages } = await renderInStudio("applePay", "completed", {
      teleport: { route: "checkout" },
    });
    const teleporter = teleportFor(result.current.session);
    if (teleporter.kind !== "app") throw new Error("a paywall in an app has the app's teleporter");
    vi.spyOn(teleporter, "available").mockReturnValue(true);
    const begin = vi.spyOn(teleporter, "begin").mockResolvedValue("abandoned");

    const outcome = await buy(result, "stripe");

    expect(begin).toHaveBeenCalledWith(expect.objectContaining({ productReference: "stripe" }));
    expect(outcome).toMatchObject({ status: "abandoned" });
    expect(messages.map((message) => message.event_name)).not.toContain("purchase");
  });

  it("hands a custom store purchase to the host too", async () => {
    const { result, messages } = await renderInStudio("sheet");

    const outcome = await buy(result, "custom");

    expect(outcome).toMatchObject({ status: "completed" });
    expect(messages.map((message) => message.event_name)).toContain("purchase");
    expect(messages.map((message) => message.event_name)).not.toContain("custom_checkout_start");
  });

  it("still opens the paywall's own checkout outside the studio", async () => {
    host.current = "web-paywall";
    const { result, messages } = await renderInStudio("sheet");
    const begin = vi
      .spyOn(sessionsFor(result.current.session), "begin")
      .mockRejectedValue(new Error("no backend in tests"));

    await buy(result, "stripe");

    expect(begin).toHaveBeenCalled();
    expect(messages.map((message) => message.event_name)).not.toContain("purchase");
  });
});
