import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SuperwallConfig, TOutgoingMessage } from "@superwall/runtime";
import { teleportFor } from "../../../src/checkout/teleport/flow";
import {
  createStudioTeleporter,
  provideInlineRouter,
  STUDIO_APP_LINK,
  STUDIO_RETURN_LINK_KEY,
  STUDIO_SWITCH_FALLBACK_MS,
  studioShowsWebHalf,
  studioPromptView,
} from "../../../src/checkout/teleport/studio";
import { usePurchase, useSuperwallSession, useTeleport } from "../../../src/hooks";
import { PaywallRouter, useRouter, type RouteMap } from "../../../src/navigation/index";
import { SuperwallProvider } from "../../../src";
import { createHost, flush } from "../../helpers";
import { PORTRAIT_PHONE, SHORT_PORTRAIT_DRAWER, stubViewport } from "../../viewport";

const config: SuperwallConfig = {
  products: { card: "live:price_1:14days-free", annual: "pro_year" },
  teleport: { route: "checkout" },
};

const products = [
  { reference: "card", productId: "live:price_1:14days-free" },
  { reference: "annual", productId: "pro_year" },
];

const studioDevice = { platform: "iOS" };

type Captured = {
  router?: ReturnType<typeof useRouter>;
  purchase?: ReturnType<typeof usePurchase>["purchase"];
  session?: ReturnType<typeof useSuperwallSession>;
  teleport?: ReturnType<typeof useTeleport>;
};

const captured: Captured = {};

let pressBack = () => {};

const withReturnLink = (link: string) =>
  window.history.replaceState(null, "", `/?transport=editor&${STUDIO_RETURN_LINK_KEY}=${link}`);

const returns: unknown[] = [];

const ReturnListener = () => {
  useTeleport({
    onReturn: () => returns.push("return"),
    onReturnData: (data) => returns.push({ data }),
  });
  return null;
};

const Page = ({ name }: { name: string }) => {
  captured.router = useRouter();
  captured.purchase = usePurchase().purchase;
  captured.session = useSuperwallSession();
  captured.teleport = useTeleport();
  return <p>{name}</p>;
};

const routes: RouteMap = {
  index: { default: () => <Page name="index" /> },
  checkout: { default: () => <Page name="checkout" /> },
  plans: { default: () => <Page name="plans" /> },
};

const mount = async ({
  device = studioDevice,
  surfaceConfig = config,
}: { device?: Record<string, unknown>; surfaceConfig?: SuperwallConfig } = {}) => {
  const outgoing: TOutgoingMessage[] = [];
  const { transport } = createHost({
    products,
    device,
    purchase: "completed",
    onOutgoing: (message) => outgoing.push(message),
  });
  pressBack = () => transport.accept({ event_name: "back_button_input" });
  render(
    <SuperwallProvider config={surfaceConfig} transport={transport}>
      <ReturnListener />
      <PaywallRouter routes={routes} transition="none" />
    </SuperwallProvider>,
  );
  await flush();
  return outgoing;
};

const teleports = (outgoing: TOutgoingMessage[]) =>
  outgoing.filter((message) => message.event_name === "open_url_external");

const statusNow = () => {
  if (!captured.session) throw new Error("no session");
  return teleportFor(captured.session).getStatus();
};

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);
  await Promise.resolve();
};

const switched = () =>
  act(async () => {
    vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);
  });

beforeEach(() => {
  vi.useFakeTimers();
  returns.length = 0;
  window.history.replaceState(null, "", "/?transport=editor");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("the studio teleport never calls the backend");
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  for (const node of document.querySelectorAll(".sw-teleport, .sw-teleport-dim")) node.remove();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("teleporting in the studio", () => {
  it("tells the host it teleported and shows the teleport route inline, without the backend", async () => {
    const outgoing = await mount();

    await act(async () => captured.router?.push("checkout"));

    await switched();

    expect(screen.getByText("checkout")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    const [message] = teleports(outgoing);
    expect(message).toMatchObject({ event_name: "open_url_external", teleport: true });
    const url = new URL(String(Reflect.get(message ?? {}, "url")));
    expect(url.searchParams.get("sw_nav")).toBe("checkout");
    expect(url.searchParams.get("transport")).toBe("editor");
    expect(statusNow()).toEqual({ status: "arrived" });
  });

  it("stays on the web half for pushes there, and returns when going back from its first route", async () => {
    const outgoing = await mount();
    await act(async () => captured.router?.push("plans", { teleport: true }));
    await switched();
    await act(async () => captured.router?.push("checkout"));
    await switched();

    expect(screen.getByText("checkout")).toBeTruthy();
    expect(teleports(outgoing)).toHaveLength(1);

    await act(async () => captured.router?.back());
    expect(screen.getByText("plans")).toBeTruthy();
    expect(statusNow()).toEqual({ status: "arrived" });

    await act(async () => captured.router?.back());
    await switched();
    expect(screen.getByText("index")).toBeTruthy();
    expect(statusNow()).toEqual({ status: "idle" });

    await act(async () => captured.router?.push("checkout"));

    await switched();
    expect(teleports(outgoing)).toHaveLength(2);
  });

  it("returns to the app when a reset leaves the web half", async () => {
    await mount();
    await act(async () => captured.router?.push("checkout"));
    await switched();
    await act(async () => captured.router?.reset([]));
    await switched();

    expect(screen.getByText("index")).toBeTruthy();
    expect(statusNow()).toEqual({ status: "idle" });
  });

  it("teleports a Stripe purchase to the teleport route with the tapped product", async () => {
    const outgoing = await mount();
    let result: Promise<unknown> = Promise.resolve();
    await act(async () => {
      result = captured.purchase?.("card") ?? Promise.resolve();
      await settle();
    });

    expect(screen.getByText("checkout")).toBeTruthy();
    const url = new URL(String(Reflect.get(teleports(outgoing)[0] ?? {}, "url")));
    expect(url.searchParams.get("sw_nav")).toBe("checkout");
    expect(url.searchParams.get("sw_ref")).toBe("card");
    expect(statusNow()).toEqual({ status: "arrived", productReference: "card" });

    await act(async () => captured.router?.back());
    await switched();
    await expect(result).resolves.toMatchObject({
      status: "abandoned",
      product: { reference: "card" },
    });
  });

  it("refuses a teleport route the paywall does not have, without telling the host", async () => {
    const outgoing = await mount({ surfaceConfig: { ...config, teleport: { route: "missing" } } });
    let failure: unknown;
    await act(async () => {
      try {
        await captured.purchase?.("card");
      } catch (error) {
        failure = error;
      }
    });

    expect(String(failure)).toContain('Unknown route "missing"');
    expect(teleports(outgoing)).toHaveLength(0);
    expect(statusNow()).toEqual({ status: "idle" });
    expect(screen.getByText("index")).toBeTruthy();
  });

  it("teleports a purchase to the current route when the paywall names none", async () => {
    const outgoing = await mount({ surfaceConfig: { ...config, teleport: true } });
    await act(async () => captured.router?.push("plans"));
    await switched();
    await act(async () => {
      void captured.purchase?.("card");
      await settle();
    });

    const url = new URL(String(Reflect.get(teleports(outgoing)[0] ?? {}, "url")));
    expect(url.searchParams.get("sw_nav")).toBe("plans");
    expect(captured.router?.name).toBe("plans");
    expect(captured.router?.depth).toBe(2);
  });

  it("settles the app's purchase with the one bought on the web half", async () => {
    await mount();
    let result: Promise<unknown> = Promise.resolve();
    await act(async () => {
      result = captured.purchase?.("card") ?? Promise.resolve();
      await settle();
    });
    await act(async () => {
      await captured.purchase?.("card");
      await flush();
    });

    await expect(result).resolves.toMatchObject({
      status: "completed",
      product: { reference: "card" },
    });
  });

  it("shows the purchase as completed on the web half once it is bought there", async () => {
    await mount();
    await act(async () => {
      void captured.purchase?.("card");
      await settle();
    });
    await act(async () => {
      await captured.purchase?.("card");
      await flush();
    });

    expect(captured.teleport).toMatchObject({
      status: "completed",
      paidElsewhere: false,
      productReference: "card",
    });
  });

  const buyOnTheWebHalf = async () => {
    await act(async () => {
      void captured.purchase?.("card");
      await settle();
    });
    await act(async () => {
      await captured.purchase?.("card");
      await flush();
    });
  };

  it("shows the teleport page's success screen once it is bought there, as on a device", async () => {
    await mount();
    await buyOnTheWebHalf();

    const page = screen.getByRole("status", { name: "You're all set" });
    expect(page.textContent).toContain("Your purchase is complete.");
    expect(page.textContent).toContain("Powered by Superwall");
    expect(page.getAttribute("dir")).toBe("ltr");
    expect(screen.getByRole("button", { name: "Return to App" })).toBeTruthy();
  });

  it("returns to the app from the success screen's Return to App and takes the screen away", async () => {
    await mount();
    await buyOnTheWebHalf();

    await act(async () => screen.getByRole("button", { name: "Return to App" }).click());
    await flush();
    await switched();

    expect(captured.router?.name).toBe("index");
    expect(statusNow()).toEqual({ status: "idle" });
    expect(screen.queryByRole("status", { name: "You're all set" })).toBeNull();
  });

  it("writes the success screen in the device's language and direction", async () => {
    await mount({ device: { platform: "iOS", deviceLocale: "ar" } });
    await buyOnTheWebHalf();

    expect(document.querySelector(".sw-teleport")?.getAttribute("dir")).toBe("rtl");
  });

  const direct = { ...config, teleport: { route: "checkout", completion: "direct" as const } };

  it("asks Safari to open the app with completion direct: the page dims, hints at Open and stays put", async () => {
    withReturnLink("scheme");
    vi.stubGlobal("innerWidth", 402);
    vi.stubGlobal("innerHeight", 714);
    const outgoing = await mount({ surfaceConfig: direct });
    await buyOnTheWebHalf();

    expect(captured.router?.name).toBe("checkout");
    expect(outgoing).toContainEqual({
      event_name: "open_deep_link",
      link: `${STUDIO_APP_LINK}?reason=purchased`,
    });
    expect(document.querySelector(".sw-teleport-dim")).not.toBeNull();
    expect(document.querySelector(".sw-teleport-dim-caption")?.textContent).toBe(
      "You're all set.\nTap to go back to the app",
    );
    expect(screen.queryByRole("status", { name: "You're all set" })).toBeNull();
    window.dispatchEvent(new Event("focus"));
  });

  it("cancels the switch to Safari when Back is pressed before it happens", async () => {
    await mount();

    await act(async () => captured.router?.push("checkout"));
    await act(async () => pressBack());
    await switched();

    expect(captured.router?.name).not.toBe("checkout");
    expect(statusNow()).toEqual({ status: "idle" });
  });

  it("goes back to the app when Open is tapped, taking the dim away", async () => {
    withReturnLink("scheme");
    await mount({ surfaceConfig: direct });
    await buyOnTheWebHalf();

    await act(async () => pressBack());
    await flush();
    await act(async () => vi.runAllTimers());

    expect(captured.router?.name).toBe("index");
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
  });

  it("shows the success screen when the prompt is cancelled, as Safari does", async () => {
    withReturnLink("scheme");
    await mount({ surfaceConfig: direct });
    await buyOnTheWebHalf();

    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => vi.runAllTimers());

    expect(captured.router?.name).toBe("checkout");
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
    expect(screen.getByRole("status", { name: "You're all set" })).toBeTruthy();
  });

  it("leaves a cancelled prompt alone once the shopper is back in the app", async () => {
    withReturnLink("scheme");
    await mount({ surfaceConfig: direct });
    await buyOnTheWebHalf();
    await act(async () => pressBack());
    await flush();
    await switched();

    await act(async () => window.dispatchEvent(new Event("focus")));

    expect(screen.queryByRole("status", { name: "You're all set" })).toBeNull();
  });

  it("asks Safari to open the app after a direct purchase even with a universal link, since no tap opened it", async () => {
    const outgoing = await mount({ surfaceConfig: direct });
    await buyOnTheWebHalf();

    expect(captured.router?.name).toBe("checkout");
    expect(outgoing).toContainEqual({
      event_name: "open_deep_link",
      link: `${STUDIO_APP_LINK}?reason=purchased`,
    });
    expect(document.querySelector(".sw-teleport-dim")).not.toBeNull();

    await act(async () => pressBack());
    await flush();
    await switched();
    expect(captured.router?.name).toBe("index");
  });

  it("opens the app at once when Return to App is tapped with a universal link", async () => {
    const outgoing = await mount();
    await buyOnTheWebHalf();

    await act(async () => screen.getByRole("button", { name: "Return to App" }).click());
    await switched();

    expect(captured.router?.name).toBe("index");
    expect(outgoing.some((message) => message.event_name === "open_deep_link")).toBe(false);
  });

  it("stays on the success screen, with no way back, when the app has no link at all", async () => {
    withReturnLink("none");
    const outgoing = await mount({ surfaceConfig: direct });
    await buyOnTheWebHalf();

    const page = screen.getByRole("status", { name: "You're all set" });
    expect(page.textContent).toContain("You can go back to the app now.");
    expect(screen.queryByRole("button", { name: "Return to App" })).toBeNull();
    expect(outgoing.some((message) => message.event_name === "open_deep_link")).toBe(false);
  });

  it("asks Safari before Return to App opens an app with only a URL scheme", async () => {
    withReturnLink("scheme");
    const outgoing = await mount();
    await buyOnTheWebHalf();

    await act(async () => screen.getByRole("button", { name: "Return to App" }).click());

    expect(captured.router?.name).toBe("checkout");
    expect(outgoing).toContainEqual({
      event_name: "open_deep_link",
      link: `${STUDIO_APP_LINK}?reason=purchased`,
    });
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(screen.getByRole("status", { name: "You're all set" })).toBeTruthy();
  });

  it("asks Safari before Back leaves the first web route of an app with only a URL scheme", async () => {
    withReturnLink("scheme");
    const outgoing = await mount();
    await act(async () => captured.router?.push("checkout"));
    await switched();

    await act(async () => captured.router?.back());
    await switched();
    expect(captured.router?.name).toBe("checkout");
    expect(outgoing).toContainEqual({
      event_name: "open_deep_link",
      link: `${STUDIO_APP_LINK}?reason=closed`,
    });
    expect(document.querySelector(".sw-teleport-dim-caption")).toBeNull();

    await act(async () => pressBack());
    await flush();
    await switched();
    expect(captured.router?.name).toBe("index");
    expect(statusNow()).toEqual({ status: "idle" });
  });

  it("keeps Back on the page when nothing can open the app, and the breadcrumb still leaves", async () => {
    withReturnLink("none");
    await mount();
    await act(async () => captured.router?.push("checkout"));
    await switched();

    await act(async () => captured.router?.back());
    await act(async () => captured.teleport?.returnToApp());
    await switched();
    expect(captured.router?.name).toBe("checkout");

    await act(async () => pressBack());
    await flush();
    await switched();
    expect(captured.router?.name).toBe("index");
  });

  it("steps the router back as usual on a back press in the app", async () => {
    await mount();
    await act(async () => captured.router?.push("plans"));
    await switched();

    await act(async () => pressBack());
    await flush();
    await switched();
    expect(captured.router?.name).toBe("index");
  });

  it("describes the studio's Safari to the hint, so it points at Open", () => {
    vi.stubGlobal("innerWidth", 402);
    vi.stubGlobal("innerHeight", 714);
    expect(studioPromptView()).toMatchObject({
      innerWidth: 402,
      innerHeight: 714,
      screenWidth: 402,
      screenHeight: 874,
    });
  });

  it("does nothing from a success screen the shopper already left", async () => {
    await mount();
    await buyOnTheWebHalf();
    const button = screen.getByRole("button", { name: "Return to App" });
    await act(async () => captured.router?.back());
    await flush();
    await act(async () => captured.router?.push("plans"));
    await switched();

    await act(async () => button.click());

    expect(captured.router?.name).toBe("plans");
  });

  it("returns to the app from useTeleport().returnToApp() on the web half", async () => {
    const outgoing = await mount();
    await act(async () => captured.router?.push("checkout"));
    await switched();
    await act(async () => captured.router?.push("plans"));
    await switched();
    await act(async () => captured.teleport?.returnToApp());
    await flush();
    await switched();

    expect(teleports(outgoing)).toHaveLength(1);
    expect(captured.router?.name).toBe("index");
    expect(statusNow()).toEqual({ status: "idle" });
  });

  it("hands the app the data the web half passed to returnToApp() once it is back", async () => {
    await mount();
    await act(async () => captured.router?.push("checkout"));
    await switched();
    await act(async () => captured.teleport?.returnToApp({ data: { to: "app-store" } }));
    await flush();
    await switched();

    expect(captured.router?.name).toBe("index");
    expect(returns).toEqual(["return", { data: { to: "app-store" } }]);

    await act(async () => captured.router?.push("checkout"));

    await switched();
    await act(async () => captured.router?.back());
    await switched();
    expect(returns).toEqual(["return", { data: { to: "app-store" } }, "return"]);
  });

  it("hands the app no data when the web half returns without any", async () => {
    await mount();
    await act(async () => captured.router?.push("checkout"));
    await switched();
    await act(async () => captured.teleport?.returnToApp());
    await flush();
    await switched();

    expect(captured.router?.name).toBe("index");
    expect(returns).toEqual(["return"]);
  });

  it("hands the app no data when the web half is left by the router", async () => {
    await mount();
    await act(async () => captured.router?.push("checkout"));
    await switched();
    await act(async () => captured.router?.back());
    await switched();
    await act(async () => captured.router?.push("checkout"));
    await switched();
    await act(async () => captured.router?.reset([]));
    await switched();

    expect(returns).toEqual(["return", "return"]);
  });

  it("buys store products in the app without teleporting", async () => {
    const outgoing = await mount();
    await act(async () => {
      await captured.purchase?.("annual");
      await flush();
    });

    expect(teleports(outgoing)).toHaveLength(0);
    expect(screen.getByText("index")).toBeTruthy();
  });

  it("pushes as usual on an Android device", async () => {
    const outgoing = await mount({ device: { platform: "Android" } });
    await act(async () => captured.router?.push("checkout"));
    await switched();

    expect(screen.getByText("checkout")).toBeTruthy();
    expect(teleports(outgoing)).toHaveLength(0);
    expect(statusNow()).toEqual({ status: "idle" });
  });

  it("pushes as usual on a paywall without teleport", async () => {
    const outgoing = await mount({ surfaceConfig: { products: config.products } });
    await act(async () => captured.router?.push("checkout", { teleport: true }));
    await switched();

    expect(screen.getByText("checkout")).toBeTruthy();
    expect(teleports(outgoing)).toHaveLength(0);
  });
});

const phone = {
  platform: "iOS",
  deviceModel: "iPhone18,3",
  safeAreaInsets: { top: 59, right: 0, bottom: 34, left: 0 },
};
const root = () => document.documentElement;
const floor = (edge: string) => root().style.getPropertyValue(`--sw-safe-area-floor-${edge}`);

describe("the document on the studio's web half", () => {
  it("describes the browser after a teleport, without the app's floors", async () => {
    await mount({ device: phone });
    expect(root().getAttribute("data-sw-platform")).toBe("ios");
    expect(floor("top")).toBe("59px");

    await act(async () => captured.router?.push("checkout"));

    await switched();

    expect(root().getAttribute("data-sw-platform")).toBe("web");
    expect(root().hasAttribute("data-sw-idiom")).toBe(false);
    expect(root().hasAttribute("data-sw-cutout")).toBe(false);
    expect(floor("top")).toBe("");
    expect(floor("bottom")).toBe("");
    expect(document.body.classList.contains("web2app")).toBe(true);
  });

  it("stays the browser once the purchase completes there", async () => {
    await mount({ device: phone });
    await act(async () => {
      void captured.purchase?.("card");
      await settle();
    });
    await act(async () => {
      await captured.purchase?.("card");
      await flush();
    });

    expect(statusNow()).toMatchObject({ status: "completed" });
    expect(root().getAttribute("data-sw-platform")).toBe("web");
  });

  it("describes the app again once the shopper goes back", async () => {
    await mount({ device: phone });
    await act(async () => captured.router?.push("checkout"));
    await switched();
    await act(async () => captured.router?.back());
    expect(root().getAttribute("data-sw-platform")).toBe("web");
    await switched();

    expect(root().getAttribute("data-sw-platform")).toBe("ios");
    expect(root().getAttribute("data-sw-idiom")).toBe("phone");
    expect(floor("top")).toBe("59px");
    expect(floor("bottom")).toBe("34px");
    expect(document.body.classList.contains("web2app")).toBe(false);
  });

  it("keeps the app as it is until the host has switched to Safari, then shows the route there", async () => {
    await mount({ device: phone });
    await act(async () => captured.router?.push("checkout"));

    expect(root().getAttribute("data-sw-platform")).toBe("ios");
    expect(screen.queryByText("checkout")).toBeNull();

    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });

    expect(root().getAttribute("data-sw-platform")).toBe("web");
    expect(screen.getByText("checkout")).toBeTruthy();
  });

  it("holds the Safari page on top of the app until the host has switched back", async () => {
    await mount({ device: phone });
    await act(async () => captured.router?.push("checkout"));
    await switched();
    await act(async () => captured.router?.back());

    expect(
      document.querySelector('[data-sw-route="checkout"]')?.getAttribute("data-sw-state"),
    ).toBe("exiting");
    expect(root().getAttribute("data-sw-platform")).toBe("web");
    expect(statusNow()).toEqual({ status: "arrived" });
    await act(async () => captured.router?.reset([]));
    expect(returns).toEqual([]);

    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });

    expect(document.querySelector('[data-sw-route="checkout"]')).toBeNull();
    expect(root().getAttribute("data-sw-platform")).toBe("ios");
    expect(statusNow()).toEqual({ status: "idle" });
    expect(returns).toEqual(["return"]);
  });

  it("describes the app again after a reset leaves the web half", async () => {
    await mount({ device: phone });
    await act(async () => captured.router?.push("checkout"));
    await switched();
    await act(async () => captured.router?.reset([]));
    await switched();

    expect(root().getAttribute("data-sw-platform")).toBe("ios");
    expect(root().getAttribute("data-sw-cutout")).toBe("island");
    expect(floor("top")).toBe("59px");
    expect(floor("bottom")).toBe("34px");
  });

  it("describes the app again once the paywall closes on the web half", async () => {
    await mount({ device: phone });
    await act(async () => captured.router?.push("checkout"));
    await switched();
    expect(root().getAttribute("data-sw-platform")).toBe("web");

    await act(async () => {
      captured.session?.close();
      await flush();
    });
    await switched();

    expect(statusNow()).toEqual({ status: "idle" });
    expect(root().getAttribute("data-sw-platform")).toBe("ios");
    expect(floor("top")).toBe("59px");
    expect(floor("bottom")).toBe("34px");
  });

  it("keeps the app's insets on a phone in landscape, where the studio floats Safari's bar over the page", async () => {
    const viewport = stubViewport({ width: 874, height: 300 });
    const landscapePhone = {
      ...phone,
      safeAreaInsets: { top: 0, right: 59, bottom: 21, left: 59 },
    };
    await mount({ device: landscapePhone });
    await act(async () => captured.router?.push("checkout"));
    await switched();

    expect(statusNow()).toEqual({ status: "arrived" });
    expect(root().getAttribute("data-sw-platform")).toBe("ios");
    expect(root().getAttribute("data-sw-cutout")).toBe("island");
    expect(floor("left")).toBe("59px");
    expect(floor("bottom")).toBe("21px");

    act(() => viewport.resize(PORTRAIT_PHONE));

    expect(root().getAttribute("data-sw-platform")).toBe("web");
    expect(floor("left")).toBe("");
  });

  it("describes the browser on a tablet in landscape, where the studio draws Safari's bounds", async () => {
    stubViewport({ width: 1180, height: 820 });
    await mount({
      device: { platform: "iOS", deviceModel: "iPad16,3", safeAreaInsets: { top: 24, bottom: 20 } },
    });
    await act(async () => captured.router?.push("checkout"));
    await switched();

    expect(root().getAttribute("data-sw-platform")).toBe("web");
    expect(floor("top")).toBe("");
  });

  it("describes the browser after a teleport from a short drawer on a portrait phone", async () => {
    stubViewport(SHORT_PORTRAIT_DRAWER);
    await mount({ device: phone });
    await act(async () => captured.router?.push("checkout"));
    await switched();

    expect(root().getAttribute("data-sw-platform")).toBe("web");
    expect(floor("left")).toBe("");
    expect(floor("bottom")).toBe("");
  });

  it("keeps the app's attributes when the push does not teleport", async () => {
    await mount({ device: phone, surfaceConfig: { products: config.products } });
    await act(async () => captured.router?.push("checkout"));
    await switched();

    expect(root().getAttribute("data-sw-platform")).toBe("ios");
    expect(floor("top")).toBe("59px");
  });
});

const router = () => ({ check: () => {}, push: () => {}, back: () => {} });

const session = (posted: unknown[] = []) => ({
  getSnapshot: () =>
    ({
      device: { platform: "iOS" },
      config: { teleport: { route: "checkout" } },
    }) as never,
  postMessage: (message: unknown) => {
    posted.push(message);
  },
});

describe("the studio teleporter", () => {
  it("is unavailable, and fails to begin, without a router to push on", async () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);

    expect(teleporter.available()).toBe(false);
    await expect(teleporter.begin({ query: {} })).resolves.toBe("failed");
  });

  it("forgets a router once it unmounts, but not a newer one", () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    const stale = provideInlineRouter(paywall, router());
    const remove = provideInlineRouter(paywall, router());
    stale();
    expect(teleporter.available()).toBe(true);
    remove();
    expect(teleporter.available()).toBe(false);
  });

  it("returns to the app when the paywall closes on the web half", async () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    provideInlineRouter(paywall, router());
    const returned = vi.fn();
    teleporter.on("return", returned);

    const outcome = teleporter.begin({ query: {} });
    teleporter.endPresentation();
    vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);

    await expect(outcome).resolves.toBe("abandoned");
    expect(returned).toHaveBeenCalledOnce();
    expect(teleporter.getStatus()).toEqual({ status: "idle" });
  });

  it("returns to the app when the session reports the paywall closed", async () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    provideInlineRouter(paywall, router());
    const listeners = new Map<string, () => void>();
    const off = vi.fn();
    const detach = teleporter.attach({
      ...paywall,
      purchase: vi.fn(),
      on: (name: string, handler: () => void) => {
        listeners.set(name, handler);
        return off;
      },
    } as never);

    const outcome = teleporter.begin({ query: {} });
    listeners.get("paywall_close")?.();
    vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);

    await expect(outcome).resolves.toBe("abandoned");
    expect(teleporter.getStatus()).toEqual({ status: "idle" });
    detach();
    expect(off).toHaveBeenCalledOnce();
  });

  it("pushes the teleport route once the studio has switched to Safari, and not after a return", () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    const push = vi.fn();
    provideInlineRouter(paywall, { check: () => {}, push, back: () => {} });

    void teleporter.begin({ query: {}, route: "checkout" });
    expect(push).not.toHaveBeenCalled();
    vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);
    expect(push).toHaveBeenCalledWith("checkout");

    teleporter.endPresentation();
    void teleporter.begin({ query: {}, route: "checkout" });
    teleporter.endPresentation();
    vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);
    expect(push).toHaveBeenCalledOnce();
  });

  it("stays in the app when the paywall closes before the studio has switched to Safari", () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    const push = vi.fn();
    provideInlineRouter(paywall, { check: () => {}, push, back: () => {} });

    void teleporter.begin({ query: {}, route: "checkout" });
    teleporter.endPresentation();
    vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);

    expect(push).not.toHaveBeenCalled();
    expect(studioShowsWebHalf(paywall)).toBe(false);
    expect(teleporter.getStatus()).toEqual({ status: "idle" });
  });

  it("hands a purchase made in the app straight through", async () => {
    const teleporter = createStudioTeleporter(session());
    const bought = { status: "completed" as const };

    await expect(teleporter.handOff("card", () => Promise.resolve(bought))).resolves.toBe(bought);
    expect(teleporter.getStatus()).toEqual({ status: "idle" });
  });

  it("leaves the web half as it was when its purchase throws", async () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    provideInlineRouter(paywall, router());
    const outcome = teleporter.begin({ query: {}, productReference: "card" });
    const failure = new Error("declined");

    const result = teleporter.handOff("card", () => Promise.reject(failure));

    await expect(result).rejects.toBe(failure);
    let settled = false;
    void outcome.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(teleporter.getStatus()).toEqual({ status: "arrived", productReference: "card" });
  });

  it("keeps the app waiting through an abandon in Safari, and settles it abandoned once back", async () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    provideInlineRouter(paywall, router());
    const outcome = teleporter.begin({ query: {}, productReference: "card" });
    let settled: unknown;
    void outcome.then((value) => (settled = value));

    await teleporter.handOff("card", () => Promise.resolve({ status: "abandoned" as const }));
    await Promise.resolve();
    expect(settled).toBeUndefined();

    teleporter.endPresentation();
    vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);
    await Promise.resolve();
    expect(settled).toBe("abandoned");
  });

  it("settles the app's purchase with a failure in Safari once the shopper is back", async () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    provideInlineRouter(paywall, router());
    const outcome = teleporter.begin({ query: {}, productReference: "card" });

    await teleporter.handOff("card", () => Promise.resolve({ status: "failed" as const }));
    await Promise.resolve();
    teleporter.endPresentation();
    vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);

    await expect(outcome).resolves.toMatchObject({ reference: "card", reported: true });
  });

  it("stays in the app when a purchase completes after the shopper went back", async () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    provideInlineRouter(paywall, router());
    void teleporter.begin({ query: {} });
    let finish: (value: { status: "completed" }) => void = () => {};
    const result = teleporter.handOff(
      "card",
      () => new Promise<{ status: "completed" }>((resolve) => (finish = resolve)),
    );

    teleporter.endPresentation();
    finish({ status: "completed" });
    await result;
    await Promise.resolve();
    vi.advanceTimersByTime(STUDIO_SWITCH_FALLBACK_MS);

    expect(teleporter.getStatus()).toEqual({ status: "idle" });
  });

  it("completes a route teleport without a tapped product once it is bought there", async () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    provideInlineRouter(paywall, router());
    const returned = vi.fn();
    teleporter.on("return", returned);
    teleporter.endPresentation();
    void teleporter.begin({ query: {} });

    await teleporter.handOff("card", () => Promise.resolve({ status: "completed" as const }));
    await Promise.resolve();

    expect(returned).not.toHaveBeenCalled();
    expect(teleporter.getStatus()).toEqual({ status: "completed", paidElsewhere: false });
  });

  it("leaves the web half from Return to App only while the paywall has a router", async () => {
    const paywall = session();
    const teleporter = createStudioTeleporter(paywall);
    const back = vi.fn();
    const unmount = provideInlineRouter(paywall, { check: () => {}, push: () => {}, back });
    void teleporter.begin({ query: {}, productReference: "card" });
    await teleporter.handOff("card", () => Promise.resolve({ status: "completed" as const }));
    await Promise.resolve();
    unmount();

    (document.querySelector(".sw-teleport button") as HTMLButtonElement).click();

    expect(back).not.toHaveBeenCalled();
    teleporter.endPresentation();
  });

  it("does nothing for the app-only actions", async () => {
    const teleporter = createStudioTeleporter(session());
    teleporter.prefetch();
    teleporter.beginPresentation();
    teleporter.refreshIntroductoryOffer();
    teleporter.open();
    teleporter.cancel();
    teleporter.returnToApp();

    expect(teleporter.fallback()).toBeUndefined();
    expect(teleporter.inFlight()).toBe(false);
    await expect(teleporter.showWaitingScreen()).resolves.toBe(false);
    await expect(teleporter.handleReturn()).resolves.toBe(false);
  });
});
