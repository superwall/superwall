import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SuperwallConfig, TOutgoingMessage } from "@superwall/runtime";
import { encodeQueryPatch } from "../../src/checkout/teleport/boot";
import { pageNavigation } from "../../src/checkout/teleport/page";
import { useActions, usePurchase, useSuperwallSession } from "../../src/hooks";
import { PaywallRouter, useQueryState, useRouter, type RouteMap } from "../../src/navigation/index";
import { createWrapper, flush } from "../helpers";
import { appTeleport } from "../checkout/teleport/halves";

const config: SuperwallConfig = {
  products: { card: "live:price_1:14days-free", annual: "pro_year" },
  teleport: { route: "checkout", fallbacks: { card: "annual" } },
};

const products = [
  { reference: "card", productId: "live:price_1:14days-free" },
  { reference: "annual", productId: "pro_year", variables: { price: "$39.99" } },
];

const appDevice = { platform: "iOS", publicApiKey: "pk_test", sdkVersionPadded: "004.018.000" };

type Captured = {
  router?: ReturnType<typeof useRouter>;
  purchase?: ReturnType<typeof usePurchase>["purchase"];
  close?: () => void;
  session?: ReturnType<typeof useSuperwallSession>;
};

const captured: Captured = {};

const setFragment = (fragment: string) =>
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${window.location.search}#${fragment}`,
  );

const fail = (): never => {
  throw new Error("no session");
};

const Page = ({ name }: { name: string }) => {
  captured.router = useRouter();
  captured.purchase = usePurchase().purchase;
  captured.close = useActions().close;
  captured.session = useSuperwallSession();
  const [goal, setGoal] = useQueryState("goal");
  return (
    <div>
      <p>{name}</p>
      <p>goal:{goal ?? "none"}</p>
      <button type="button" onClick={() => setGoal("sleep")}>
        answer
      </button>
    </div>
  );
};

const routes: RouteMap = {
  index: { default: () => <Page name="index" /> },
  checkout: { default: () => <Page name="checkout" /> },
  plans: { default: () => <Page name="plans" /> },
};

const mount = async (
  device: Record<string, unknown> = appDevice,
  queryState?: boolean,
  surfaceConfig: SuperwallConfig = config,
) => {
  const outgoing: TOutgoingMessage[] = [];
  const Wrapper = createWrapper({
    config: surfaceConfig,
    host: { products, device, onOutgoing: (message) => outgoing.push(message) },
  });
  render(
    <Wrapper>
      <PaywallRouter routes={routes} transition="none" queryState={queryState} />
    </Wrapper>,
  );
  await flush();
  return outgoing;
};

const stubApi = () => {
  const bodies: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(
        JSON.stringify(
          url.endsWith("checkout/teleport")
            ? { teleportId: "v1:tp", url: "https://acme.superwall.app/sw-teleport/v1:tp" }
            : { status: "pending" },
        ),
      );
    }),
  );
  return bodies;
};

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "__SW_TELEPORT__");
  window.history.replaceState(null, "", "/");
});

describe("teleporting from the app", () => {
  it("opens the web instead of pushing the teleport route, carrying the flow's answers", async () => {
    const bodies = stubApi();
    const outgoing = await mount();
    fireEvent.click(screen.getByRole("button", { name: "answer" }));

    await act(async () => {
      captured.router?.push("checkout");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText("index")).toBeTruthy();
    expect(bodies[0]).toMatchObject({ route: "checkout", session: { query: { goal: "sleep" } } });
    expect(outgoing.map((message) => message.event_name)).toContain("open_url_external");

    await act(async () => captured.router?.push("plans"));
    expect(screen.getByText("plans")).toBeTruthy();
  });

  it("teleports any push asked to, and pushes the rest as usual", async () => {
    const bodies = stubApi();
    await mount();

    await act(async () => {
      captured.router?.push("plans", { teleport: true });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("index")).toBeTruthy();
    expect(bodies[0]).toMatchObject({ route: "plans" });

    await act(async () => captured.router?.push("plans", { transition: "none" }));
    expect(screen.getByText("plans")).toBeTruthy();
  });

  it("teleports a Stripe purchase to the route the shopper is on when the paywall names none", async () => {
    const bodies = stubApi();
    await mount(appDevice, undefined, { ...config, teleport: true });
    await act(async () => captured.router?.push("plans"));

    await act(async () => {
      void captured.purchase?.("card");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(bodies[0]).toMatchObject({ route: "plans", productReference: "card" });
    act(() => appTeleport(captured.session ?? fail()).cancel());
  });

  it("resolves a handed-off purchase with the product the store sold, or the one tapped", async () => {
    stubApi();
    await mount();
    let result: Promise<unknown> = Promise.resolve();
    await act(async () => {
      result = captured.purchase?.("card") ?? Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await captured.purchase?.("unknown");
      await flush();
    });
    await expect(result).resolves.toMatchObject({ product: { reference: "card" } });
  });

  it("pushes the teleport route in the app when the push says teleport: false", async () => {
    const bodies = stubApi();
    await mount();
    await act(async () => {
      captured.router?.push("checkout", { teleport: false });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("checkout")).toBeTruthy();
    expect(bodies).toHaveLength(0);
  });

  it("pushes the route as usual on an SDK that cannot teleport", async () => {
    await mount({ ...appDevice, sdkVersionPadded: "004.017.000" });
    await act(async () => captured.router?.push("checkout"));
    expect(screen.getByText("checkout")).toBeTruthy();
  });

  it("teleports a Stripe purchase and resolves it once settled, or buys the fallback natively", async () => {
    stubApi();
    await mount();
    const session = captured.session;
    if (!session) throw new Error("no session");

    let result: Promise<unknown> = Promise.resolve();
    await act(async () => {
      result = captured.purchase?.("card") ?? Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => appTeleport(session).cancel());
    await expect(result).resolves.toMatchObject({
      status: "abandoned",
      product: { reference: "card" },
    });

    await act(async () => {
      result = captured.purchase?.("card") ?? Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await captured.purchase?.("annual");
      await flush();
    });
    await expect(result).resolves.toMatchObject({
      status: "completed",
      product: { reference: "annual" },
    });
  });
});

const bootWebHalf = () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}")),
  );
  Reflect.set(window, "__SW_TELEPORT__", {
    id: "v1:tp",
    route: "checkout",
    returnUrl: "myapp://superwall/return",
    session: { query: { goal: "sleep" } },
  });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
};

describe("the web half of a teleport", () => {
  it("opens on the teleported route with the answers, and goes back to the app from it", async () => {
    bootWebHalf();
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    await mount({ platform: "iOS", publicApiKey: "pk_test" });

    expect(screen.getByText("checkout")).toBeTruthy();
    expect(screen.getByText("goal:sleep")).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get("sw_nav")).toBe("checkout");
    expect(captured.router?.canGoBack()).toBe(true);

    await act(async () => captured.router?.push("plans"));
    expect(screen.getByText("plans")).toBeTruthy();
    await act(async () => captured.router?.back());
    expect(screen.getByText("checkout")).toBeTruthy();
    expect(go).not.toHaveBeenCalled();

    await act(async () => captured.router?.back());
    expect(go).toHaveBeenCalledWith("myapp://superwall/return?reason=closed");

    captured.close?.();
    expect(go).toHaveBeenCalledTimes(2);
  });

  it("follows the flow the app sends with a later tap, in the link's fragment", async () => {
    bootWebHalf();
    await mount({ platform: "iOS", publicApiKey: "pk_test" });
    expect(screen.getByText("goal:sleep")).toBeTruthy();

    await act(async () => {
      setFragment(`ref=card&s=${encodeQueryPatch({ goal: "focus" })}`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(screen.getByText("goal:focus")).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(screen.getByText("goal:focus")).toBeTruthy();

    Reflect.deleteProperty(window, "__SW_TELEPORT__");
    await act(async () => {
      setFragment(`s=${encodeQueryPatch({ goal: "rest" })}`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(screen.getByText("goal:focus")).toBeTruthy();
  });

  it("keeps the answers the app carried when the paywall keeps its state out of the URL", async () => {
    bootWebHalf();
    await mount({ platform: "iOS", publicApiKey: "pk_test" }, false);

    expect(screen.getByText("checkout")).toBeTruthy();
    expect(screen.getByText("goal:sleep")).toBeTruthy();
  });

  it("reads the flow the app saved once the host's key is in, for a page opened from its link", async () => {
    Reflect.set(window, "__SW_TELEPORT__", {
      id: "v1:tp",
      route: "checkout",
      returnUrl: "myapp://superwall/return",
      loadSession: true,
    });
    const fetchMock = vi.fn(
      async (_url: string) =>
        new Response(JSON.stringify({ session: { query: { goal: "sleep" } } })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const sessionReads = () =>
      fetchMock.mock.calls.filter(([url]) => url.includes("checkout/teleport/session/read"));
    const Wrapper = createWrapper({ config, host: { products, device: { platform: "iOS" } } });
    const view = render(
      <Wrapper>
        <PaywallRouter routes={routes} transition="none" />
      </Wrapper>,
    );
    await flush();
    expect(screen.getByText("goal:none")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      captured.session?.accept([
        { event_name: "template_variables", variables: { device: { publicApiKey: "pk_web" } } },
      ]);
      await flush();
    });
    await act(async () => {
      captured.session?.accept([{ event_name: "template_variables", variables: {} }]);
      await flush();
    });

    expect(sessionReads()).toHaveLength(1);
    expect(screen.getByText("goal:sleep")).toBeTruthy();
    view.unmount();
  });

  it("gives useUser() the email and attributes the teleport stored, for a page opened from its link", async () => {
    Reflect.set(window, "__SW_TELEPORT__", {
      id: "v1:tp",
      route: "checkout",
      returnUrl: "myapp://superwall/return",
      loadSession: true,
      variables: { user: {} },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              session: { query: {} },
              email: "shopper@example.com",
              userAttributes: { plan: "family" },
            }),
          ),
      ),
    );
    const outgoing: TOutgoingMessage[] = [];
    const Wrapper = createWrapper({
      config,
      host: {
        products,
        device: { platform: "iOS" },
        onOutgoing: (message) => outgoing.push(message),
      },
    });
    const view = render(
      <Wrapper>
        <PaywallRouter routes={routes} transition="none" />
      </Wrapper>,
    );
    await flush();
    expect(captured.session?.getSnapshot().user.email).toBeUndefined();

    await act(async () => {
      captured.session?.accept([
        {
          event_name: "template_variables",
          variables: { device: { publicApiKey: "pk_web" }, user: {} },
        },
      ]);
      await flush();
    });

    expect(captured.session?.getSnapshot().user).toMatchObject({
      email: "shopper@example.com",
      plan: "family",
    });
    expect(outgoing).toContainEqual(
      expect.objectContaining({ event_name: "user_attribute_updated" }),
    );

    await act(async () => {
      captured.session?.accept([
        { event_name: "template_variables", variables: { device: { publicApiKey: "pk_web" } } },
      ]);
      await flush();
    });
    expect(captured.session?.getSnapshot().user.email).toBe("shopper@example.com");
    view.unmount();
  });

  it("stops filling the user when the page unmounts before the stored session arrives", async () => {
    Reflect.set(window, "__SW_TELEPORT__", {
      id: "v1:tp",
      route: "checkout",
      returnUrl: "myapp://superwall/return",
      loadSession: true,
      variables: { user: {} },
    });
    let answer: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.endsWith("checkout/teleport/session/read")
          ? new Promise<Response>((resolve) => (answer = resolve))
          : new Promise<Response>(() => undefined),
      ),
    );
    const Wrapper = createWrapper({
      config,
      host: { products, device: { platform: "iOS" }, onOutgoing: () => undefined },
    });
    const view = render(
      <Wrapper>
        <PaywallRouter routes={routes} transition="none" />
      </Wrapper>,
    );
    await flush();
    await act(async () => {
      captured.session?.accept([
        {
          event_name: "template_variables",
          variables: { device: { publicApiKey: "pk_web" }, user: {} },
        },
      ]);
      await flush();
    });
    const session = captured.session;
    view.unmount();
    await act(async () => {
      answer?.(
        new Response(JSON.stringify({ session: { query: {} }, email: "shopper@example.com" })),
      );
      await flush();
    });
    await act(async () => {
      session?.accept([
        {
          event_name: "template_variables",
          variables: { device: { publicApiKey: "pk_web" }, user: {} },
        },
      ]);
      await flush();
    });
    expect(session?.getSnapshot().user.email).toBeUndefined();
  });

  it("closes the paywall as usual off the web half", async () => {
    const outgoing = await mount();
    captured.close?.();
    expect(outgoing.map((message) => message.event_name)).toContain("close");
  });
});
