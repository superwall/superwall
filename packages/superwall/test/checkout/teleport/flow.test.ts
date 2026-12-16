import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SuperwallTeleportConfig } from "@superwall/runtime";
import { isLoading, startLoading, subscribeLoading } from "../../../src/checkout/loading";
import { checkoutUrlFor, TELEPORT_TTL_MS } from "../../../src/checkout/teleport/app";
import { teleportFor } from "../../../src/checkout/teleport/flow";
import {
  ANSWER_WAIT_MS,
  FOCUS_WAIT_MS,
  APP_OPEN_WAIT_MS,
  PROMPT_WAIT_MS,
  openApp,
  pageNavigation,
  restoreTeleportSession,
  type TeleportUser,
} from "../../../src/checkout/teleport/page";
import { flowQuery, type AttachedSession } from "../../../src/checkout/teleport/teleporter";
import { warmTeleportPage } from "../../../src/checkout/teleport/api";
import {
  lastWebFailure,
  leadOf,
  purchaseEventsFor,
  type PurchaseAttempt,
} from "../../../src/checkout/events";
import { appTeleport, teleportPage } from "./halves";

type Fixture = {
  teleport?: SuperwallTeleportConfig | null;
  trial?: { eligible: boolean };
  device?: Record<string, unknown>;
  postPurchase?: "dismiss" | "stay";
  fallbackPrice?: string;
  user?: Record<string, unknown>;
};

const products = (fallbackPrice: string | undefined) => {
  const list = [
    { reference: "card", productId: "live:price_1:14days-free", variables: {}, source: "inline" },
    {
      reference: "annual",
      productId: "pro_year",
      variables: fallbackPrice === undefined ? {} : { price: fallbackPrice },
      source: "sdk",
    },
  ];
  return {
    products: list,
    productsByReference: Object.fromEntries(list.map((p) => [p.reference, p])),
  };
};

const fakeSession = ({
  teleport = { route: "checkout", fallbacks: { card: "annual" } },
  device = {},
  postPurchase,
  fallbackPrice = "$39.99",
  trial = { eligible: false },
  user = { appUserId: "user_1" },
}: Fixture = {}) => {
  const posted: Record<string, unknown>[] = [];
  const handlers = new Map<string, Set<() => void>>();
  const purchases: string[] = [];
  let presentation: Record<string, unknown> | undefined;
  const session: AttachedSession = {
    getSnapshot: () =>
      ({
        device: {
          platform: "iOS",
          publicApiKey: "pk_test",
          sdkVersionPadded: "004.018.000",
          ...device,
        },
        user,
        params: {},
        ...products(fallbackPrice),
        introductoryOffer: trial,
        config: { teleport: teleport ?? undefined, postPurchase },
        paywall: {
          id: "7",
          identifier: "pw",
          ...(presentation === undefined ? {} : { presentation }),
        },
      }) as never,
    postMessage: (message) => posted.push(message),
    purchase: (async (reference: string) => {
      purchases.push(reference);
      return {
        status: "completed",
        product: products(fallbackPrice).productsByReference[reference],
      };
    }) as never,
    on: ((event: string, handler: () => void) => {
      const set = handlers.get(event) ?? new Set();
      set.add(handler);
      handlers.set(event, set);
      return () => set.delete(handler);
    }) as never,
  };
  const fire = (event: string, payload?: Record<string, unknown>) => {
    if (event === "paywall_open") presentation = payload;
    for (const handler of handlers.get(event) ?? []) handler();
  };
  return {
    session,
    posted,
    purchases,
    fire,
    events: () => posted.map((message) => message.event_name),
  };
};

type Reply = unknown | ((body: unknown) => unknown);

const api = (routes: Record<string, Reply[] | Reply>) => {
  const queues = new Map(
    Object.entries({ "checkout/teleport/session/read": {}, ...routes }).map(([path, reply]) => [
      path,
      Array.isArray(reply) ? [...reply] : [reply],
    ]),
  );
  const calls: { path: string; body: unknown; init: RequestInit }[] = [];
  const warmed: string[] = [];
  const loads: { src: string; crossOrigin: string | null; referrerPolicy: string }[] = [];
  vi.stubGlobal(
    "Image",
    class {
      crossOrigin: string | null = null;
      referrerPolicy = "";
      set src(value: string) {
        warmed.push(value);
        loads.push({
          src: value,
          crossOrigin: this.crossOrigin,
          referrerPolicy: this.referrerPolicy,
        });
      }
    },
  );
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === "GET") throw new Error(`a GET through fetch, which the CSP blocks: ${url}`);
    const path = new URL(url).pathname.replace(/^.*\/public\/v1\//, "");
    const body: unknown = JSON.parse(String(init.body));
    calls.push({ path, body, init });
    const queue = queues.get(path);
    if (queue === undefined || queue.length === 0) throw new Error(`no reply for ${path}`);
    const reply = queue.length > 1 ? queue.shift() : queue[0];
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    const value = typeof reply === "function" ? reply(body) : reply;
    return new Response(JSON.stringify(value));
  });
  vi.stubGlobal("fetch", fetchMock);
  return Object.assign(calls, { warmed, loads });
};

const created = {
  teleportId: "v1:tp",
  url: "https://acme.superwall.app/sw-teleport/v1:tp?sw_doc=x",
};

const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
};

const setVisibility = (state: "visible" | "hidden") => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
};

const app = () => Reflect.get(window, "app") as Record<string, (arg?: unknown) => Promise<boolean>>;

const handleReturn = (reason?: string) =>
  app().handleTeleportReturn?.(reason === undefined ? undefined : { reason });

const boot = (over: Record<string, unknown> = {}) =>
  Reflect.set(window, "__SW_TELEPORT__", {
    id: "v1:tp",
    route: "checkout",
    returnUrl: "myapp://superwall/return",
    appLinkUrl: "https://acme.superwall.link/app-link/superwall/return",
    ...over,
  });

const attached: (() => void)[] = [];

const attach = (session: AttachedSession) => {
  const detach = teleportFor(session).attach(session);
  attached.push(detach);
  return detach;
};

beforeEach(() => {
  vi.useFakeTimers();
  Reflect.set(window, "app", {});
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(async () => {
  for (const detach of attached.splice(0)) detach();
  window.dispatchEvent(new Event("pagehide"));
  await settle();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setVisibility("visible");
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
  Reflect.deleteProperty(window, "__SW_TELEPORT__");
  Reflect.deleteProperty(window, "app");
  document.querySelectorAll(".sw-teleport, .sw-teleport-dim").forEach((node) => node.remove());
});

describe("whether a paywall can teleport", () => {
  it("can inside an iOS app on SuperwallKit 4.18 with a key and a teleport route", () => {
    expect(appTeleport(fakeSession().session).available()).toBe(true);
  });

  it("cannot without a route, on Android, on an older SDK, without a key, in the Web SDK or on the web half", () => {
    expect(appTeleport(fakeSession({ teleport: null }).session).available()).toBe(false);
    expect(appTeleport(fakeSession({ device: { platform: "Android" } }).session).available()).toBe(
      false,
    );
    expect(
      appTeleport(fakeSession({ device: { sdkVersionPadded: "004.017.000" } }).session).available(),
    ).toBe(false);
    expect(appTeleport(fakeSession({ device: { publicApiKey: "" } }).session).available()).toBe(
      false,
    );

    window.history.replaceState(null, "", "/?client_surface=web-sdk");
    expect(appTeleport(fakeSession().session).available()).toBe(false);
    window.history.replaceState(null, "", "/");

    Reflect.set(window, "__SW_TELEPORT__", { id: "v1:tp", route: "checkout" });
    expect(teleportFor(fakeSession().session).kind).toBe("page");
  });
});

const withoutRandomUUID = () =>
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });

describe("a paywall outside a secure context", () => {
  it("builds its teleporter without crypto.randomUUID, so the paywall still renders", () => {
    withoutRandomUUID();
    expect(typeof crypto.randomUUID).toBe("undefined");
    expect(() => teleportFor(fakeSession().session)).not.toThrow();
    expect(() => teleportFor(fakeSession({ teleport: null }).session)).not.toThrow();
  });

  it("cannot teleport when the page is not a secure context, as over http on a LAN address", () => {
    vi.stubGlobal("isSecureContext", false);
    expect(appTeleport(fakeSession().session).available()).toBe(false);
    vi.stubGlobal("isSecureContext", true);
    expect(appTeleport(fakeSession().session).available()).toBe(true);
  });

  it("makes its own presentation id on the first create, keeps it, and makes a new one per presentation", async () => {
    withoutRandomUUID();
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
    });
    const { session, fire } = fakeSession();
    attach(session);
    await settle();
    const ids = () =>
      calls
        .filter((call) => call.path === "checkout/teleport")
        .map((call) => (call.body as { presentationId?: string }).presentationId);
    const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(ids()).toHaveLength(1);
    const first = ids()[0];
    expect(first).toMatch(v4);

    fire("template_substitutions_prefix");
    await settle();
    expect(ids()).toEqual([first, first]);

    fire("paywall_open");
    await settle();
    expect(ids()).toHaveLength(3);
    expect(ids()[2]).toMatch(v4);
    expect(ids()[2]).not.toBe(first);
  });
});

const leftAt = (at: number, round: number) => ({
  session: { query: {}, returned: { data: { round }, at } },
});

describe("a teleport from the app", () => {
  it("creates the teleport, opens it, shows the waiting screen once away, and redeems once paid", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": [
        { status: "pending" },
        {
          status: "completed",
          checkoutContextId: "ctx_1",
          checkoutProductIdentifier: "live:price_1:14days-free",
        },
      ],
    });
    const loading: boolean[] = [];
    const unsubscribe = subscribeLoading((value) => loading.push(value));
    const { session, posted, events } = fakeSession({
      teleport: { route: "checkout", introductoryOfferEligibility: "eligible" },
      postPurchase: "stay",
    });
    const teleporter = appTeleport(session);
    const changes = vi.fn();
    teleporter.subscribe(changes);

    const outcome = teleporter.begin({ productReference: "card", query: { goal: "sleep" } });
    await settle();

    expect(loading).toEqual([true, false]);
    expect(isLoading()).toBe(false);
    expect(calls[0]?.path).toBe("checkout/teleport");
    expect(calls[0]?.body).toMatchObject({
      store: "stripe",
      route: "checkout",
      productReference: "card",
      session: { query: { goal: "sleep" } },
      context: {
        paywall: { paywallId: "7" },
        presentment: { isFreeTrialAvailable: true },
        identity: { appUserId: "user_1" },
      },
    });
    expect(events()).toEqual(["stripe_checkout_start", "open_url_external"]);
    expect(posted[0]).toEqual({
      event_name: "stripe_checkout_start",
      checkout_context_id: "v1:tp",
      product_identifier: "live:price_1:14days-free",
    });
    const opened = new URL(String(posted[1]?.url));
    expect(opened.searchParams.get("sw_ref")).toBe("card");
    expect(new URLSearchParams(opened.hash.slice(1)).get("ref")).toBe("card");
    expect(posted[1]).toMatchObject({
      teleport: true,
      teleport_id: "v1:tp",
      product_identifier: "live:price_1:14days-free",
      waiting_screen: true,
    });
    expect(teleporter.getStatus()).toEqual({ status: "idle" });

    setVisibility("hidden");
    expect(teleporter.getStatus()).toEqual({
      status: "waiting",
      returned: false,
      productReference: "card",
    });
    expect(document.querySelector(".sw-teleport[role=dialog]")).not.toBeNull();
    expect(posted.at(-1)).toMatchObject({
      event_name: "teleport_watch_start",
      teleport_id: "v1:tp",
      public_api_key: "pk_test",
    });
    expect(String(posted.at(-1)?.teleport_status_url)).toContain("checkout/teleport/status");

    await settle(2_000);
    await settle(2_000);

    await expect(outcome).resolves.toBe("completed");
    expect(posted.slice(-2)).toEqual([
      { event_name: "teleport_watch_end" },
      {
        event_name: "stripe_checkout_complete",
        checkout_context_id: "ctx_1",
        product_identifier: "live:price_1:14days-free",
        should_dismiss: false,
      },
    ]);
    expect(teleporter.getStatus()).toEqual({ status: "idle" });
    expect(changes).toHaveBeenCalled();
    await settle(300);
    expect(document.querySelector(".sw-teleport")).toBeNull();
    unsubscribe();
  });

  it("teleports a route with no product and no screen of its own, still waiting on the screen's timing", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
    });
    const { session, posted, events } = fakeSession({
      teleport: { route: "plans", overlay: false },
    });
    const teleporter = appTeleport(session);

    void teleporter.begin({ query: {} });
    await settle(1_500);

    expect(calls[0]?.body).not.toHaveProperty("productReference");
    expect(calls[0]?.body).toMatchObject({
      context: { presentment: { isFreeTrialAvailable: false } },
    });
    expect(events()).toEqual(["open_url_external", "teleport_watch_start"]);
    expect(posted[0]).not.toHaveProperty("waiting_screen");
    expect(posted[0]).toMatchObject({ teleport: true, teleport_id: "v1:tp" });
    expect(posted[0]).not.toHaveProperty("product_identifier");
    expect(new URL(String(posted[0]?.url)).searchParams.has("sw_ref")).toBe(false);
    expect(teleporter.getStatus()).toEqual({ status: "waiting", returned: false });
    expect(document.querySelector(".sw-teleport")).toBeNull();
    await expect(teleporter.showWaitingScreen()).resolves.toBe(false);
  });

  it("opens the link with the prepaid-card rule the tap asked for", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session, posted } = fakeSession();
    void appTeleport(session).begin({ productReference: "card", query: {}, prepaidCards: "block" });
    await settle();
    const opened = posted.find((message) => message.event_name === "open_url_external");
    expect(new URLSearchParams(new URL(String(opened?.url)).hash.slice(1)).get("p")).toBe("block");
  });

  it("starts waiting on its own after a moment, or at once when the SDK asks", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const first = fakeSession();
    void appTeleport(first.session).begin({ productReference: "card", query: {} });
    await settle(1_500);
    expect(teleportFor(first.session).getStatus().status).toBe("waiting");

    const second = fakeSession();
    attach(second.session);
    void appTeleport(second.session).begin({ productReference: "card", query: {} });
    await settle();
    const shown = app().showTeleportWaitingScreen?.();
    await settle(250);
    await expect(shown).resolves.toBe(true);
    expect(teleportFor(second.session).getStatus().status).toBe("waiting");
    const screens = document.querySelectorAll(".sw-teleport");
    expect(screens).toHaveLength(2);
    expect(screens[0]?.hasAttribute("data-instant")).toBe(false);
    expect(screens[1]?.hasAttribute("data-instant")).toBe(true);
  });

  it("names no product to the SDK for a reference the store never delivered", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session, events, posted } = fakeSession();
    void appTeleport(session).begin({ productReference: "missing", query: {} });
    await settle();
    expect(events()).toEqual(["open_url_external"]);
    expect(posted[0]).toMatchObject({ teleport_id: "v1:tp" });
    expect(posted[0]).not.toHaveProperty("product_identifier");
  });

  it("is a failed purchase when the teleport cannot be created, and nothing without a route", async () => {
    api({ "checkout/teleport": new Response("{}", { status: 422 }) });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { session, events } = fakeSession();

    await expect(appTeleport(session).begin({ productReference: "card", query: {} })).resolves.toBe(
      "failed",
    );
    expect(error).toHaveBeenCalledWith("Opening the web checkout failed:", expect.any(Error));
    expect(events()).toEqual([]);
    expect(isLoading()).toBe(false);

    await expect(
      appTeleport(fakeSession({ teleport: null }).session).begin({ query: {} }),
    ).resolves.toBe("failed");
  });

  it("refuses a create answer without an id or link", async () => {
    api({ "checkout/teleport": { teleportId: "v1:tp" } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(appTeleport(fakeSession().session).begin({ query: {} })).resolves.toBe("failed");
  });

  it("redeems a checkout the teleport page bound once Stripe says it is paid", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "claimed", checkoutContextId: "ctx_2" },
      "checkout/status": [{ status: "pending" }, { status: "completed" }],
    });
    const { session, posted } = fakeSession();
    const outcome = appTeleport(session).begin({ productReference: "card", query: {} });
    await settle();
    await settle(2_000);
    await settle(2_000);

    await expect(outcome).resolves.toBe("completed");
    expect(posted.at(-1)).toEqual({
      event_name: "stripe_checkout_complete",
      checkout_context_id: "ctx_2",
      product_identifier: "live:price_1:14days-free",
      should_dismiss: true,
    });
  });

  it("finishes a paid custom store checkout as one, with its transaction id, never asking Stripe", async () => {
    const custom = { checkoutContextId: "ctx_c", checkoutProductIdentifier: "custom|acme_monthly" };
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": [
        { status: "claimed", ...custom },
        { status: "completed", ...custom, customTransactionId: "txn_1" },
      ],
    });
    const { session, posted } = fakeSession();
    const outcome = appTeleport(session).begin({ productReference: "card", query: {} });
    await settle();
    await settle(2_000);
    await settle(2_000);

    await expect(outcome).resolves.toBe("completed");
    expect(posted.at(-1)).toEqual({
      event_name: "custom_checkout_complete",
      product_identifier: "acme_monthly",
      custom_transaction_id: "txn_1",
      should_dismiss: true,
    });
    expect(calls.map((call) => call.path)).not.toContain("checkout/status");
  });

  it("names a paid custom store product by the paywall's own identifier for it, never a Stripe one", async () => {
    const custom = {
      checkoutContextId: "ctx_c",
      checkoutProductIdentifier: "custom|live:price_plan",
    };
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": [
        { status: "claimed", ...custom },
        { status: "completed", ...custom, customTransactionId: "txn_1" },
      ],
    });
    const { session, posted } = fakeSession();
    const snapshot = session.getSnapshot();
    session.getSnapshot = () => ({
      ...snapshot,
      products: [
        ...snapshot.products,
        { reference: "nameless", variables: {}, source: "sdk" },
        { reference: "web", productId: "stripe|live:price_plan", variables: {}, source: "inline" },
        { reference: "plan", productId: "custom|live:price_plan", variables: {}, source: "sdk" },
      ],
    });
    const outcome = appTeleport(session).begin({ productReference: "card", query: {} });
    await settle();
    await settle(2_000);
    await settle(2_000);

    await expect(outcome).resolves.toBe("completed");
    expect(posted.at(-1)).toMatchObject({
      event_name: "custom_checkout_complete",
      product_identifier: "custom|live:price_plan",
    });
  });

  it("abandons an expired teleport without calling it a cancel", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "expired" } });
    const { session, posted } = fakeSession();
    const teleporter = appTeleport(session);
    const cancelled = vi.fn();
    teleporter.on("cancel", cancelled);
    const outcome = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    await settle(2_000);

    await expect(outcome).resolves.toBe("abandoned");
    expect(cancelled).not.toHaveBeenCalled();
    expect(posted.at(-1)).toEqual({
      event_name: "stripe_checkout_abandon",
      checkout_context_id: "v1:tp",
      product_identifier: "live:price_1:14days-free",
    });
  });

  it("keeps checking through failures, slows down after two minutes, and gives up at the time limit", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": [new Error("offline"), { status: "weird" }],
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { session } = fakeSession();
    const outcome = appTeleport(session).begin({ productReference: "card", query: {} });
    await settle();
    await settle(2_000);
    expect(warn).toHaveBeenCalledWith(
      "Checking the web checkout failed; retrying:",
      expect.any(Error),
    );

    const at = calls.length;
    await settle(2 * 60 * 1000);
    const fast = calls.length - at;
    await settle(60 * 1000);
    expect(calls.length - at - fast).toBeLessThanOrEqual(13);

    await settle(TELEPORT_TTL_MS);
    await expect(outcome).resolves.toBe("abandoned");
  });

  it("waits twice as long once the web page has bound a checkout", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": {
        status: "claimed",
        checkoutContextId: "ctx_3",
        checkoutProductIdentifier: "live:price_1:no-trial",
      },
      "checkout/status": { status: "pending" },
    });
    const { session, posted } = fakeSession();
    const outcome = appTeleport(session).begin({ productReference: "card", query: {} });
    let done = false;
    void outcome.then(() => (done = true));
    await settle();
    await settle(TELEPORT_TTL_MS + 10_000);
    expect(done).toBe(false);
    await settle(TELEPORT_TTL_MS);
    await expect(outcome).resolves.toBe("abandoned");
    expect(posted.at(-1)).toMatchObject({ checkout_context_id: "ctx_3" });
  });

  it("checks at once when the shopper returns, stays waiting behind a loader, and abandons once still unpaid after the grace", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session, posted } = fakeSession();
    const teleporter = appTeleport(session);
    attach(session);
    await settle();
    const returned = vi.fn();
    const cancelled = vi.fn();
    teleporter.on("return", returned);
    teleporter.on("cancel", cancelled);
    const outcome = teleporter.begin({ productReference: "card", query: {} });
    await settle(1_500);
    const loading: boolean[] = [];
    const unsubscribe = subscribeLoading((value) => loading.push(value));

    const back = handleReturn();
    expect(document.querySelector(".sw-teleport")).toBeNull();
    await settle(250);
    await expect(back).resolves.toBe(true);
    expect(returned).toHaveBeenCalledOnce();
    expect(loading).toEqual([true, false]);
    expect(posted.at(-1)).toEqual({ event_name: "teleport_watch_end" });
    expect(teleporter.getStatus()).toEqual({
      status: "waiting",
      returned: true,
      productReference: "card",
    });
    await expect(handleReturn("closed")).resolves.toBe(false);
    expect(loading).toEqual([true, false]);
    await settle(2_000);
    await settle(16_000);

    await expect(outcome).resolves.toBe("abandoned");
    expect(cancelled).not.toHaveBeenCalled();
    expect(teleporter.getStatus()).toEqual({ status: "idle" });
    await expect(handleReturn()).resolves.toBe(false);
    unsubscribe();
  });

  it("shows the page's failed payment while waiting, reports each new one once, and keeps waiting", async () => {
    const declined = { code: "card_declined", declineCode: "insufficient_funds" };
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": [
        { status: "claimed", checkoutContextId: "ctx_2", failure: declined },
        { status: "claimed", checkoutContextId: "ctx_2", failure: declined },
        { status: "claimed", checkoutContextId: "ctx_2" },
        { status: "claimed", checkoutContextId: "ctx_2" },
        { status: "claimed", checkoutContextId: "ctx_2", failure: declined },
      ],
      "checkout/status": [
        { status: "pending" },
        { status: "pending" },
        { status: "pending" },
        { status: "pending", failure: { code: "expired_card" } },
        { status: "pending" },
      ],
    });
    const { session } = fakeSession();
    const failed = vi.fn();
    purchaseEventsFor(session).on("failure", failed);
    const teleporter = appTeleport(session);
    const outcome = teleporter.begin({ productReference: "card", query: {} });
    let done = false;
    void outcome.then(() => (done = true));
    await settle();
    await settle(2_000);

    const insufficientFunds = {
      reason: "insufficient_funds",
      store: "stripe",
      code: "card_declined",
      declineCode: "insufficient_funds",
    };
    expect(teleporter.getStatus()).toEqual({
      status: "waiting",
      returned: false,
      productReference: "card",
      failure: insufficientFunds,
    });
    expect(failed).toHaveBeenCalledWith({ referenceName: "card", failure: insufficientFunds });

    await settle(2_000);
    expect(failed).toHaveBeenCalledOnce();

    await settle(2_000);
    expect(teleporter.getStatus()).not.toHaveProperty("failure");

    await settle(2_000);
    expect(teleporter.getStatus()).toMatchObject({
      failure: { reason: "expired_card", code: "expired_card" },
    });
    await settle(2_000);
    expect(failed).toHaveBeenCalledTimes(3);
    expect(done).toBe(false);
  });

  it("keeps the failure it read while the status cannot be read", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": [
        { status: "pending", failure: { code: "card_declined" } },
        new Error("offline"),
      ],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    await settle(2_000);
    await settle(2_000);
    expect(teleporter.getStatus()).toMatchObject({ failure: { reason: "card_declined" } });
  });

  it("names the product a teleported push bought when the page's payment fails", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": {
        status: "claimed",
        checkoutContextId: "ctx_2",
        checkoutProductIdentifier: "live:price_1:14days-free",
        failure: { code: "card_declined" },
      },
      "checkout/status": { status: "pending" },
    });
    const { session } = fakeSession();
    const failed = vi.fn();
    purchaseEventsFor(session).on("failure", failed);
    void appTeleport(session).begin({ route: "checkout", query: {} });
    await settle();
    await settle(2_000);
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ referenceName: "card" }));
  });

  it("covers a failed payment's return with no loader, as a closed one", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    attach(session);
    await settle();
    void teleporter.begin({ productReference: "card", query: {} });
    await settle(1_500);
    const loading: boolean[] = [];
    const unsubscribe = subscribeLoading((value) => loading.push(value));
    const back = handleReturn("failed");
    await settle(250);
    await expect(back).resolves.toBe(true);
    expect(loading).toEqual([]);
    expect(teleporter.getStatus()).toMatchObject({ status: "waiting", returned: true });
    unsubscribe();
  });

  it("reads the failure and data the page left once the shopper is back, the page's failure first", async () => {
    const left = {
      query: { plan: "annual" },
      returned: {
        failure: {
          reason: "insufficient_funds",
          store: "stripe",
          declineCode: "insufficient_funds",
        },
        data: { offer: "apple_pay", attempts: 2 },
        at: Number.MAX_SAFE_INTEGER,
      },
    };
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": {
        status: "claimed",
        checkoutContextId: "ctx_2",
        failure: { code: "card_declined" },
      },
      "checkout/status": { status: "pending" },
      "checkout/teleport/session/read": [new Error("offline"), { session: left }],
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { session } = fakeSession();
    const failed = vi.fn();
    purchaseEventsFor(session).on("failure", failed);
    const teleporter = appTeleport(session);
    attach(session);
    const data = vi.fn();
    teleporter.on("data", data);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    await settle(2_000);
    expect(teleporter.getStatus()).toMatchObject({ failure: { reason: "card_declined" } });
    expect(calls.filter((call) => call.path === "checkout/teleport/session/read")).toHaveLength(0);

    void handleReturn("failed");
    await settle(250);
    expect(warn).toHaveBeenCalledWith(
      "Reading what the teleport page left for the app failed; retrying:",
      expect.any(Error),
    );
    expect(teleporter.getStatus()).not.toHaveProperty("data");

    await settle(2_000);
    expect(teleporter.getStatus()).toMatchObject({
      status: "waiting",
      returned: true,
      failure: left.returned.failure,
      data: { offer: "apple_pay", attempts: 2 },
    });
    expect(data).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenLastCalledWith({
      referenceName: "card",
      failure: left.returned.failure,
    });
    expect(lastWebFailure(session)).toMatchObject({
      referenceName: "card",
      failure: left.returned.failure,
    });

    await settle(2_000);
    expect(calls.filter((call) => call.path === "checkout/teleport/session/read")).toHaveLength(2);
    expect(data).toHaveBeenCalledOnce();
  });

  it("reads what the page left again for each trip to the browser, ignoring an earlier trip's", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
      "checkout/teleport/session/read": [
        leftAt(Number.MAX_SAFE_INTEGER, 1),
        leftAt(0, 1),
        leftAt(Number.MAX_SAFE_INTEGER, 2),
      ],
    });
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    attach(session);
    const data = vi.fn();
    teleporter.on("data", data);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle(1_500);
    void handleReturn("failed");
    await settle(250);
    await settle(2_000);
    expect(teleporter.getStatus()).toMatchObject({ data: { round: 1 } });

    teleporter.open();
    expect(teleporter.getStatus()).not.toHaveProperty("data");
    void handleReturn("failed");
    await settle(250);
    await settle(2_000);
    await settle(2_000);
    expect(teleporter.getStatus()).toMatchObject({ data: { round: 2 } });
    expect(data).toHaveBeenCalledTimes(2);
  });

  it("shows no data when the page left only its flow", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
      "checkout/teleport/session/read": [
        { session: { query: { plan: "annual" } } },
        { session: { query: {}, returned: { data: ["not", "an", "object"] } } },
      ],
    });
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    attach(session);
    const data = vi.fn();
    teleporter.on("data", data);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle(1_500);
    void handleReturn("closed");
    await settle(250);
    await settle(2_000);
    expect(teleporter.getStatus()).toMatchObject({ status: "waiting", returned: true });
    expect(teleporter.getStatus()).not.toHaveProperty("data");
    expect(teleporter.getStatus()).not.toHaveProperty("failure");
    expect(data).not.toHaveBeenCalled();
  });

  it("keeps checking after a return while the status cannot be read", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": [new Error("offline")] });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { session } = fakeSession();
    const outcome = appTeleport(session).begin({ productReference: "card", query: {} });
    let done = false;
    void outcome.then(() => (done = true));
    await settle();
    appTeleport(session).handleReturn();
    await settle(30_000);
    expect(done).toBe(false);
  });

  it("reopens the same teleport on a second tap, swapping the product in its link, as paywall.js does", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
    });
    const { session, posted, events } = fakeSession();
    const teleporter = appTeleport(session);
    const opened = vi.fn();
    teleporter.on("open", opened);
    teleporter.open();
    teleporter.cancel();
    expect(events()).toEqual([]);

    const first = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.open();
    expect(posted.at(-1)).toMatchObject({
      event_name: "open_url_external",
      teleport: true,
      waiting_screen: true,
    });
    await settle(1_500);
    teleporter.open();
    expect(posted.at(-1)).not.toHaveProperty("waiting_screen");
    expect(posted.at(-1)).toMatchObject({
      teleport_id: "v1:tp",
      product_identifier: "live:price_1:14days-free",
    });
    expect(opened).toHaveBeenCalledTimes(3);

    const second = teleporter.begin({ productReference: "annual", query: {} });
    expect(posted.slice(-2)).toMatchObject([
      {
        event_name: "stripe_checkout_start",
        checkout_context_id: "v1:tp",
        product_identifier: "pro_year",
      },
      { event_name: "open_url_external" },
    ]);
    const link = new URL(String(posted.at(-1)?.url));
    expect(link.searchParams.get("sw_ref")).toBe("card");
    expect(new URLSearchParams(link.hash.slice(1)).get("ref")).toBe("annual");
    expect(events()).not.toContain("stripe_checkout_abandon");
    expect(calls.filter((call) => call.path === "checkout/teleport")).toHaveLength(1);
    teleporter.cancel();
    await expect(first).resolves.toBe("abandoned");
    await expect(second).resolves.toBe("abandoned");
  });

  it("parks a cancelled teleport: a late payment is still credited, and the next tap reuses its tab", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": [
        { status: "pending" },
        { status: "completed", checkoutContextId: "ctx_late" },
      ],
    });
    const { session, posted, events } = fakeSession();
    const teleporter = appTeleport(session);
    const cancelled = vi.fn();
    const completed = vi.fn();
    teleporter.on("cancel", cancelled);
    teleporter.on("complete", completed);

    const first = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    await expect(first).resolves.toBe("abandoned");
    expect(cancelled).toHaveBeenCalledOnce();
    expect(teleporter.getStatus()).toEqual({ status: "idle" });
    expect(posted.at(-1)).toMatchObject({
      event_name: "stripe_checkout_abandon",
      checkout_context_id: "v1:tp",
    });

    const second = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(calls.filter((call) => call.path === "checkout/teleport")).toHaveLength(2);
    expect(events().filter((name) => name === "open_url_external")).toHaveLength(2);
    expect(new URL(String(posted.at(-1)?.url)).origin).toBe("https://acme.superwall.app");
    teleporter.cancel();
    await expect(second).resolves.toBe("abandoned");

    await settle(2_000);
    expect(posted.at(-1)).toMatchObject({
      event_name: "stripe_checkout_complete",
      checkout_context_id: "ctx_late",
      should_dismiss: true,
    });
    expect(completed).toHaveBeenCalledOnce();
  });

  it("stops watching a parked teleport once it closes or its late-payment window ends", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": [{ status: "pending" }, { status: "expired" }],
    });
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    await settle(2_000);
    await settle(10 * 60 * 1000);
    expect(events().filter((name) => name === "stripe_checkout_complete")).toHaveLength(0);
  });

  it("hands a second tap made while the teleport is being created the same purchase", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": [
        { status: "pending" },
        { status: "completed", checkoutContextId: "ctx_1" },
      ],
    });
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);

    const first = teleporter.begin({ productReference: "card", query: {} });
    const second = teleporter.begin({ productReference: "card", query: {} });
    expect(second).toBe(first);
    await settle();
    await settle(2_000);
    await settle(2_000);

    await expect(first).resolves.toBe("completed");
    expect(calls.filter((call) => call.path === "checkout/teleport")).toHaveLength(1);
    expect(events().filter((name) => name === "open_url_external")).toHaveLength(1);

    const third = teleporter.begin({ productReference: "card", query: {} });
    expect(third).not.toBe(first);
    await settle();
    teleporter.cancel();
    await expect(third).resolves.toBe("abandoned");
  });

  it("finishes with the purchase's own postPurchase and writes its Stripe metadata", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "completed", checkoutContextId: "ctx_1" },
      "checkout/session/custom-metadata": {},
    });
    const { session, posted } = fakeSession({ postPurchase: "dismiss" });

    const outcome = appTeleport(session).begin({
      productReference: "card",
      query: {},
      postPurchase: "stay",
      stripeMetadata: { quiz: "q1" },
    });
    await settle();
    await settle(2_000);

    await expect(outcome).resolves.toBe("completed");
    expect(posted.at(-1)).toMatchObject({
      event_name: "stripe_checkout_complete",
      should_dismiss: false,
    });
    expect(calls.find((call) => call.path === "checkout/session/custom-metadata")?.body).toEqual({
      checkoutContextId: "ctx_1",
      metadata: { quiz: "q1" },
      timing: "post_purchase",
    });
  });

  it("logs Stripe metadata that cannot be written and still completes", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "completed", checkoutContextId: "ctx_1" },
      "checkout/session/custom-metadata": new Response("nope", { status: 400 }),
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { session } = fakeSession();

    const outcome = appTeleport(session).begin({
      productReference: "card",
      query: {},
      stripeMetadata: { quiz: "q1" },
    });
    await settle();
    await settle(2_000);

    await expect(outcome).resolves.toBe("completed");
    expect(error).toHaveBeenCalledWith("Attaching checkout metadata failed:", expect.any(Error));
  });

  it("forgets a return once the shopper reopens the browser, so the grace starts on the next one", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    const outcome = teleporter.begin({ productReference: "card", query: {} });
    let done = false;
    void outcome.then(() => (done = true));
    await settle();

    teleporter.handleReturn();
    await settle(5_000);
    teleporter.open();
    await settle(30_000);
    expect(done).toBe(false);

    teleporter.handleReturn();
    await settle(20_000);
    await expect(outcome).resolves.toBe("abandoned");
  });

  it("hands the purchase to an in-app one bought while it is in flight, once the store priced the fallback", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    expect(teleporter.fallback()).toBeUndefined();
    expect(teleporter.inFlight()).toBe(false);
    await expect(
      teleporter.handOff("annual", () => Promise.resolve({ status: "completed" as const })),
    ).resolves.toEqual({ status: "completed" });

    const outcome = teleporter.begin({ productReference: "card", query: {} });
    await settle(1_500);
    expect(teleporter.fallback()).toBe("annual");
    expect(teleporter.inFlight()).toBe(true);
    const order: string[] = [];
    const bought = teleporter.handOff("annual", () => {
      order.push(String(events().at(-1)));
      return Promise.resolve({ status: "completed" as const });
    });
    expect(order).toEqual(["teleport_watch_end"]);
    await expect(outcome).resolves.toEqual({ reference: "annual", result: bought });
    expect(teleporter.getStatus()).toEqual({ status: "idle" });
    expect(teleporter.inFlight()).toBe(false);
    expect(events()).not.toContain("stripe_checkout_abandon");
  });

  it("pays in the app from its own screen through the store, the teleport parked rather than given up", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session, purchases, events } = fakeSession();
    const teleporter = appTeleport(session);
    attach(session);
    await settle();
    const outcome = teleporter.begin({ productReference: "card", query: {} });
    await settle(1_500);
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".sw-teleport button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Complete in Browser",
      "Continue In-App Instead",
      "Cancel",
    ]);

    buttons[1]?.click();
    const settled = await outcome;
    expect(typeof settled === "object" && settled.reference).toBe("annual");
    expect(purchases).toEqual(["annual"]);
    expect(events().slice(-2)).toEqual(["haptic_feedback", "teleport_watch_end"]);
    expect(events()).not.toContain("stripe_checkout_abandon");
    expect(document.querySelector(".sw-teleport[role=dialog]")).toBeNull();
  });

  it("reports a purchase handed off to the store as its own, opened by the teleport's button", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    const started: PurchaseAttempt = {
      origin: "hero",
      originSource: "data_attribute",
      checkout: "teleport",
    };
    const outcome = teleporter.begin({ productReference: "card", query: {}, attempt: started });
    await settle(1_500);
    const handed: PurchaseAttempt = { origin: "Monthly", originSource: "button_text" };
    let seen: PurchaseAttempt | undefined;
    void teleporter.handOff(
      "annual",
      () => {
        seen = { ...handed };
        return Promise.resolve({ status: "completed" as const });
      },
      handed,
    );
    await outcome;

    expect(seen).toMatchObject({
      origin: "Monthly",
      originSource: "button_text",
      checkout: "teleport_hand_off",
      openedBy: "hero",
      separate: true,
      closes: started,
    });
    expect(leadOf(handed)).toBe(started);
    expect(started).toMatchObject({
      origin: "hero",
      checkout: "teleport",
      abandonReason: "handed_off",
    });
  });

  it("buys in the app from its own screen as a purchase of its own, opened by the teleport's button", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    attach(session);
    await settle();
    const seen: [string, PurchaseAttempt | undefined][] = [];
    const bus = purchaseEventsFor(session);
    const stops = (["start", "complete"] as const).map((event) =>
      bus.on(event, ({ attempt }) => seen.push([event, attempt])),
    );
    const started: PurchaseAttempt = { origin: "hero", checkout: "teleport" };
    const outcome = teleporter.begin({ productReference: "card", query: {}, attempt: started });
    await settle(1_500);
    document.querySelectorAll<HTMLButtonElement>(".sw-teleport button")[1]?.click();
    const settled = await outcome;
    if (typeof settled === "object") await settled.result;
    await settle();
    for (const stop of stops) stop();

    const own = seen[0]?.[1];
    expect(seen.map(([event, attempt]) => [event, attempt === own])).toEqual([
      ["start", true],
      ["complete", true],
    ]);
    expect(own).toMatchObject({
      origin: "sw_teleport_pay_in_app",
      originSource: "framework",
      checkout: "teleport_in_app_fallback",
      openedBy: "hero",
      closes: started,
      lead: started,
    });
    expect(started).toMatchObject({
      origin: "hero",
      checkout: "teleport",
      abandonReason: "paid_in_app",
    });
  });

  it("offers no fallback the store hasn't priced, nor for a product without one", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const unpriced = appTeleport(fakeSession({ fallbackPrice: "" }).session);
    void unpriced.begin({ productReference: "card", query: {} });
    await settle();
    expect(unpriced.fallback()).toBeUndefined();

    const bare = appTeleport(fakeSession({ teleport: { route: "checkout" } }).session);
    void bare.begin({ productReference: "card", query: {} });
    await settle();
    expect(bare.fallback()).toBeUndefined();

    const routeOnly = appTeleport(fakeSession().session);
    void routeOnly.begin({ query: {} });
    await settle();
    expect(routeOnly.fallback()).toBeUndefined();

    const missing = appTeleport(
      fakeSession({ teleport: { route: "checkout", fallbacks: { card: "gone" } } }).session,
    );
    void missing.begin({ productReference: "card", query: {} });
    await settle();
    expect(missing.fallback()).toBeUndefined();
  });

  it("drops a status answer that arrives after the teleport was settled", async () => {
    let answer: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("checkout/teleport")) return new Response(JSON.stringify(created));
        return new Promise<Response>((resolve) => (answer = resolve));
      }),
    );
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    const outcome = teleporter.begin({ productReference: "card", query: {} });
    await settle(2_000);
    teleporter.cancel();
    answer?.(new Response(JSON.stringify({ status: "completed", checkoutContextId: "ctx" })));
    await settle();
    await expect(outcome).resolves.toBe("abandoned");
    expect(events()).not.toContain("stripe_checkout_complete");
  });

  it("drops a checkout answer that arrives after the teleport was settled", async () => {
    let answer: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("checkout/teleport")) return new Response(JSON.stringify(created));
        if (url.endsWith("checkout/teleport/status")) {
          return new Response(JSON.stringify({ status: "claimed", checkoutContextId: "ctx" }));
        }
        return new Promise<Response>((resolve) => (answer = resolve));
      }),
    );
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    const outcome = teleporter.begin({ productReference: "card", query: {} });
    await settle(2_000);
    teleporter.cancel();
    answer?.(new Response(JSON.stringify({ status: "completed" })));
    await settle();
    await expect(outcome).resolves.toBe("abandoned");
    expect(events()).not.toContain("stripe_checkout_complete");
  });

  it("drops a failed check that arrives after the teleport was settled", async () => {
    let fail: ((error: Error) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("checkout/teleport")) return new Response(JSON.stringify(created));
        return new Promise<Response>((_, reject) => (fail = reject));
      }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle(2_000);
    teleporter.cancel();
    fail?.(new Error("late"));
    await settle(10_000);
    expect(teleporter.getStatus()).toEqual({ status: "idle" });
  });
});

const fragmentOf = (message: Record<string, unknown> | undefined) =>
  new URLSearchParams(new URL(String(message?.url)).hash.slice(1));

const patchOf = (message: Record<string, unknown> | undefined): unknown => {
  const encoded = fragmentOf(message).get("s");
  if (encoded === null) return undefined;
  const binary = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
};

describe("the user attributes a teleport stores", () => {
  const createBody = async (user: Record<string, unknown>) => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
    });
    const teleporter = appTeleport(fakeSession({ user }).session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    const create = calls.find((call) => call.path === "checkout/teleport");
    return (create?.body as { context: Record<string, unknown> } | undefined)?.context ?? {};
  };

  it("sends the user's flat values beside the identity", async () => {
    const context = await createBody({
      appUserId: "user_1",
      email: "shopper@example.com",
      plan: "family",
      kids: 2,
      premium: false,
    });
    expect(context.userAttributes).toEqual({
      appUserId: "user_1",
      email: "shopper@example.com",
      plan: "family",
      kids: 2,
      premium: false,
    });
    expect(context.identity).toMatchObject({ appUserId: "user_1", email: "shopper@example.com" });
  });

  it("stores the user's Stripe customer with the teleport, never in its flow", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
    });
    const teleporter = appTeleport(
      fakeSession({ user: { appUserId: "user_1", stripe_customer_id: "cus_123" } }).session,
    );
    void teleporter.begin({ productReference: "card", query: { goal: "sleep" } });
    await settle();
    teleporter.cancel();
    const body = calls.find((call) => call.path === "checkout/teleport")?.body as {
      context: { userAttributes?: Record<string, unknown> };
      session: unknown;
    };
    expect(body.context.userAttributes).toMatchObject({ stripe_customer_id: "cus_123" });
    expect(body.session).toEqual({ query: { goal: "sleep" } });
    expect(JSON.stringify(body.session)).not.toContain("cus_123");
  });

  it("stores no Stripe customer when the user has none", async () => {
    const context = await createBody({ appUserId: "user_1", plan: "family" });
    expect(context.userAttributes).toEqual({ appUserId: "user_1", plan: "family" });
    expect(context).not.toHaveProperty("stripeCustomerId");
  });

  it("leaves out nested values, lists, null and numbers JSON can't carry", async () => {
    const context = await createBody({
      plan: "family",
      address: { city: "Lisbon" },
      kids: ["a", "b"],
      nickname: null,
      score: Number.NaN,
      limit: Number.POSITIVE_INFINITY,
      missing: undefined,
    });
    expect(context.userAttributes).toEqual({ plan: "family" });
  });

  it("sends no attributes when the user has no flat values", async () => {
    const context = await createBody({ address: { city: "Lisbon" }, nickname: null });
    expect(context).not.toHaveProperty("userAttributes");
    expect(context).toHaveProperty("identity");
  });

  it("drops the whole snapshot when it is over 64 KiB, and still creates the teleport", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const context = await createBody({ plan: "family", notes: "x".repeat(64 * 1024) });
    expect(context).not.toHaveProperty("userAttributes");
    expect(context).toHaveProperty("identity");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("over the 65536-byte limit"));
  });

  it("keeps a snapshot right at the limit", async () => {
    const padding = 64 * 1024 - JSON.stringify({ notes: "" }).length;
    const context = await createBody({ notes: "x".repeat(padding) });
    expect(JSON.stringify(context.userAttributes)).toHaveLength(64 * 1024);
  });
});

describe("a prepared teleport", () => {
  const second = { teleportId: "v1:tp2", url: "https://acme.superwall.app/sw-teleport/v1:tp2" };

  it("is created ahead of the tap with no product, warms the page per Stripe product, and opens at once", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
    });
    const { session, posted } = fakeSession();
    const teleporter = appTeleport(session);

    teleporter.prefetch(undefined, { goal: "sleep" });
    teleporter.prefetch();
    await settle();

    expect(calls.filter((call) => call.path === "checkout/teleport")).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({
      route: "checkout",
      session: { query: { goal: "sleep" } },
    });
    expect(calls[0]?.body).not.toHaveProperty("productReference");
    expect(calls.warmed).toEqual([
      "https://acme.superwall.app/sw-teleport/v1:tp?sw_doc=x&sw_warm=1&sw_ref=card",
    ]);

    const outcome = teleporter.begin({ productReference: "card", query: { goal: "sleep" } });
    let done = false;
    void outcome.then(() => (done = true));
    await settle();

    expect(calls.filter((call) => call.path === "checkout/teleport")).toHaveLength(1);
    expect(fragmentOf(posted.at(-1)).get("ref")).toBe("card");
    expect(patchOf(posted.at(-1))).toBeUndefined();
    expect(done).toBe(false);
    teleporter.cancel();
  });

  it("carries the flow that changed since it was prepared in the link, or saves it when too long", async () => {
    const calls = api({
      "checkout/teleport": [created, second],
      "checkout/teleport/status": { status: "pending" },
      "checkout/teleport/session": { saved: true },
    });
    const short = fakeSession();
    const teleporter = appTeleport(short.session);

    teleporter.prefetch(undefined, { goal: "sleep", level: "1" });
    await settle();
    void teleporter.begin({ productReference: "card", query: { goal: "focus", level: "1" } });
    await settle();
    expect(patchOf(short.posted.at(-1))).toEqual({ query: { goal: "focus" } });
    expect(calls.find((call) => call.path === "checkout/teleport/session")?.body).toEqual({
      teleportId: "v1:tp",
      session: { query: { goal: "focus", level: "1" } },
    });

    const loading: boolean[] = [];
    const unsubscribe = subscribeLoading((value) => loading.push(value));
    const longer = fakeSession();
    const other = appTeleport(longer.session);
    other.prefetch();
    await settle();
    const long = { essay: "x".repeat(3_000) };
    void other.begin({ productReference: "card", query: long });
    await settle();
    expect(patchOf(longer.posted.at(-1))).toBeUndefined();
    expect(calls.filter((call) => call.path === "checkout/teleport/session").at(-1)?.body).toEqual({
      teleportId: "v1:tp2",
      session: { query: long },
    });
    expect(loading).toEqual([true, false]);
    unsubscribe();
  });

  it("saves the whole flow when an answer was cleared since it was prepared, so the page never brings it back", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
      "checkout/teleport/session": { saved: true },
    });
    const { session, posted } = fakeSession();
    const teleporter = appTeleport(session);

    teleporter.prefetch(undefined, { goal: "sleep", level: "1" });
    await settle();
    void teleporter.begin({ productReference: "card", query: { level: "1" } });
    await settle();

    expect(patchOf(posted.at(-1))).toBeUndefined();
    expect(calls.find((call) => call.path === "checkout/teleport/session")?.body).toEqual({
      teleportId: "v1:tp",
      session: { query: { level: "1" } },
    });
    teleporter.cancel();
  });

  it("carries the changed flow again every time the shopper reopens the browser", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session, posted } = fakeSession();
    const teleporter = appTeleport(session);

    teleporter.prefetch(undefined, { goal: "sleep" });
    await settle();
    void teleporter.begin({ productReference: "card", query: { goal: "focus" } });
    await settle();
    teleporter.open();

    expect(posted.at(-1)).toMatchObject({ event_name: "open_url_external" });
    expect(patchOf(posted.at(-1))).toEqual({ query: { goal: "focus" } });
    teleporter.cancel();
  });

  it("opens with what it had when the flow cannot be saved", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
      "checkout/teleport/session": new Response("no", { status: 400 }),
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    teleporter.prefetch();
    await settle();
    void teleporter.begin({ productReference: "card", query: { essay: "x".repeat(3_000) } });
    await settle();
    expect(events()).toContain("open_url_external");
    expect(warn).not.toHaveBeenCalled();
    teleporter.cancel();
  });

  it("opens after at most a moment when saving the flow fails or hangs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (init.method === "GET") return new Response(null, { status: 204 });
        if (url.endsWith("checkout/teleport")) return new Response(JSON.stringify(created));
        if (url.endsWith("checkout/teleport/session"))
          return new Promise<Response>(() => undefined);
        return new Response(JSON.stringify({ status: "pending" }));
      }),
    );
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    teleporter.prefetch();
    await settle();
    void teleporter.begin({ productReference: "card", query: { essay: "x".repeat(3_000) } });
    await settle(1_000);
    expect(events()).not.toContain("open_url_external");
    await settle(500);
    expect(events()).toContain("open_url_external");
    teleporter.cancel();
  });

  it("warns and opens with what it had when saving the flow throws", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
      "checkout/teleport/session": new Error("offline"),
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    teleporter.prefetch();
    await settle();
    void teleporter.begin({ productReference: "card", query: { essay: "x".repeat(3_000) } });
    await settle();
    expect(warn).toHaveBeenCalledWith(
      "Saving the flow on the teleport failed; the page opens with what it had:",
      expect.any(Error),
    );
    expect(events()).toContain("open_url_external");
    teleporter.cancel();
  });

  it("is not used for another route, once stale, or once the trial offer changed", async () => {
    const calls = api({
      "checkout/teleport": [created, second, created, second, created],
      "checkout/teleport/status": { status: "pending" },
    });
    const creates = () => calls.filter((call) => call.path === "checkout/teleport").length;

    const route = appTeleport(fakeSession().session);
    route.prefetch();
    await settle();
    void route.begin({ route: "plans", query: {} });
    await settle();
    expect(creates()).toBe(2);

    const stale = appTeleport(fakeSession().session);
    stale.prefetch();
    await settle(10 * 60 * 1000);
    void stale.begin({ productReference: "card", query: {} });
    await settle();
    expect(creates()).toBe(4);

    const trial = { eligible: false };
    const changed = appTeleport(fakeSession({ trial }).session);
    changed.prefetch();
    await settle();
    trial.eligible = true;
    changed.prefetch();
    await settle();
    expect(creates()).toBe(6);
  });

  it("is created again on the tap when the trial offer changed since, and warms one page with no Stripe product", async () => {
    const calls = api({
      "checkout/teleport": [created, second],
      "checkout/teleport/status": { status: "pending" },
    });
    const trial = { eligible: false };
    const { session } = fakeSession({ trial });
    const teleporter = appTeleport(session);
    teleporter.prefetch();
    await settle();
    trial.eligible = true;
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(calls.filter((call) => call.path === "checkout/teleport")).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({
      context: { presentment: { isFreeTrialAvailable: true } },
    });
    teleporter.cancel();

    warmTeleportPage("https://checkout.acme.com/sw-teleport/v1:tp", []);
    expect(calls.loads.at(-1)).toEqual({
      src: "https://checkout.acme.com/sw-teleport/v1:tp?sw_warm=1",
      crossOrigin: "anonymous",
      referrerPolicy: "no-referrer",
    });
  });

  it("prepares a route the app pushes with teleport, and refreshes one prepared under another trial offer", async () => {
    const calls = api({
      "checkout/teleport": [created, second],
      "checkout/teleport/status": { status: "pending" },
    });
    const trial = { eligible: false };
    const { session } = fakeSession({ trial, teleport: true });
    const teleporter = appTeleport(session);

    teleporter.prefetch();
    expect(calls).toHaveLength(0);

    teleporter.prefetch("plans");
    await settle();
    expect(calls[0]?.body).toMatchObject({ route: "plans" });

    trial.eligible = true;
    teleporter.prefetch("plans");
    await settle();
    expect(calls[1]?.body).toMatchObject({
      route: "plans",
      context: { presentment: { isFreeTrialAvailable: true } },
    });
  });

  it("does nothing where teleport can't run, and falls back to a tap-time teleport when preparing failed", async () => {
    const calls = api({
      "checkout/teleport": [new Response("{}", { status: 422 }), created],
      "checkout/teleport/status": { status: "pending" },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    appTeleport(fakeSession({ device: { platform: "Android" } }).session).prefetch();
    appTeleport(fakeSession({ teleport: null }).session).prefetch("plans");
    expect(calls).toHaveLength(0);

    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    teleporter.prefetch();
    await settle();
    expect(warn).toHaveBeenCalledWith(
      "Preparing the teleport failed; a tap creates one instead:",
      expect.any(Error),
    );
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(calls.filter((call) => call.path === "checkout/teleport")).toHaveLength(2);
    expect(events()).toContain("open_url_external");
    teleporter.cancel();
  });
});

describe("which route a teleport opens", () => {
  it("is the one asked for, then the paywall's, then the route the shopper is on, and fails without any", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
    });
    const { session } = fakeSession({ teleport: { introductoryOfferEligibility: "ineligible" } });
    const teleporter = appTeleport(session);

    await expect(teleporter.begin({ productReference: "card", query: {} })).resolves.toBe("failed");
    expect(calls).toHaveLength(0);

    teleporter.landed("pricing");
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(calls[0]?.body).toMatchObject({
      route: "pricing",
      context: { presentment: { isFreeTrialAvailable: false } },
    });
    teleporter.cancel();
  });
});

describe("the web half of a teleport", () => {
  beforeEach(() => {
    api({});
    for (const [target, key, value] of [
      [window, "innerWidth", 402],
      [window, "innerHeight", 874],
      [window.screen, "width", 402],
      [window.screen, "height", 874],
    ] as const) {
      Object.defineProperty(target, key, { configurable: true, value });
    }
  });

  it("arrives with the product tapped in the app, binds the purchase, then completes", async () => {
    boot({ productReference: "card" });
    const calls = api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const teleporter = teleportPage(fakeSession().session);
    expect(teleporter.getStatus()).toEqual({ status: "arrived", productReference: "card" });
    const loading: boolean[] = [];
    const unsubscribe = subscribeLoading((value) => loading.push(value));

    await teleporter.completePurchase("ctx_9", {
      productIdentifier: "com.acme.pro",
      postPurchase: "stay",
    });

    expect(loading).toEqual([true, false]);
    expect(calls[0]).toMatchObject({
      path: "checkout/session/complete",
      body: { checkoutContextId: "ctx_9" },
    });
    expect(calls[0]?.init.keepalive).toBe(true);
    expect(teleporter.getStatus()).toEqual({
      status: "completed",
      paidElsewhere: false,
      productReference: "card",
    });
    expect(go).not.toHaveBeenCalled();
    const screen = document.querySelector(".sw-teleport[role=status]");
    expect(screen?.querySelector(".sw-teleport-title")?.textContent).toBe("You're all set");
    const back = screen?.querySelector<HTMLAnchorElement>("a.sw-teleport-primary");
    expect(back?.href).toBe(
      "https://acme.superwall.link/app-link/superwall/return?reason=purchased&checkout_context_id=ctx_9&product_identifier=com.acme.pro&should_dismiss=false",
    );
    const footer = screen?.querySelector<HTMLAnchorElement>(".sw-teleport-footer");
    expect(new URL(String(footer?.href)).searchParams.get("ref")).toBe("teleport");
    unsubscribe();
  });

  it("follows a product the app swaps in through the link's fragment, and clears a stuck loader", () => {
    boot();
    const { session } = fakeSession();
    const teleporter = teleportFor(session);
    const detach = attach(session);
    expect(teleporter.getStatus()).toEqual({ status: "arrived" });
    startLoading();
    window.location.hash = "#ref=annual";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(isLoading()).toBe(false);
    expect(teleporter.getStatus()).toEqual({ status: "arrived", productReference: "annual" });
    window.location.hash = "#o=1";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(teleporter.getStatus()).toEqual({ status: "arrived", productReference: "annual" });
    detach();
    window.location.hash = "#ref=card";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(teleporter.getStatus()).toEqual({ status: "arrived", productReference: "annual" });
  });

  it("opens the app at once for a direct completion, through the universal link and then the scheme", async () => {
    boot();
    api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);

    const teleporter = teleportPage(
      fakeSession({ teleport: { route: "checkout", completion: "direct" } }).session,
    );
    await teleporter.completePurchase("ctx");
    expect(teleporter.getStatus()).toEqual({ status: "completed", paidElsewhere: false });
    expect(document.querySelector(".sw-teleport")).toBeNull();
    expect(go).toHaveBeenLastCalledWith(
      "https://acme.superwall.link/app-link/superwall/return?reason=purchased&checkout_context_id=ctx&should_dismiss=true",
    );
    await settle(APP_OPEN_WAIT_MS);
    expect(go).toHaveBeenLastCalledWith(
      "myapp://superwall/return?reason=purchased&checkout_context_id=ctx&should_dismiss=true",
    );
  });

  it("logs a completion that never reaches the backend and still finishes", async () => {
    boot();
    api({ "checkout/session/complete": new Error("offline") });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const teleporter = teleportPage(fakeSession().session);
    const done = teleporter.completePurchase("ctx");
    await settle(1_000);
    await done;
    expect(warn).toHaveBeenCalledWith(
      "Completing the teleport checkout failed:",
      expect.any(Error),
    );
    expect(teleporter.getStatus()).toEqual({ status: "completed", paidElsewhere: false });
    expect(document.querySelector(".sw-teleport-body")?.textContent).not.toBe("");
  });

  it("returns to the app through the universal link, or the scheme when there is no link", () => {
    boot({ appLinkUrl: undefined });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    teleportPage(fakeSession().session).returnToApp("closed");
    expect(go).toHaveBeenLastCalledWith("myapp://superwall/return?reason=closed");
    boot();
    teleportPage(fakeSession().session).returnToApp();
    expect(go).toHaveBeenLastCalledWith("https://acme.superwall.link/app-link/superwall/return");
  });

  it("stays when the app opened from the universal link", async () => {
    boot();
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    teleportPage(fakeSession().session).returnToApp("closed");
    setVisibility("hidden");
    await settle(APP_OPEN_WAIT_MS);
    expect(go).toHaveBeenCalledTimes(1);

    setVisibility("visible");
    teleportPage(fakeSession().session).returnToApp("closed");
    window.dispatchEvent(new Event("pagehide"));
    await settle(APP_OPEN_WAIT_MS);
    expect(go).toHaveBeenCalledTimes(2);

    teleportPage(fakeSession().session).returnToApp("closed");
    setVisibility("hidden");
    setVisibility("visible");
    await settle(APP_OPEN_WAIT_MS);
    expect(go).toHaveBeenCalledTimes(3);
  });

  it("does nothing without a way back, or without a teleport", async () => {
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    boot({ returnUrl: undefined, appLinkUrl: undefined });
    teleportPage(fakeSession().session).returnToApp();
    teleportPage(fakeSession({ teleport: null }).session).returnToApp();
    await teleportPage(fakeSession({ teleport: null }).session).completePurchase("ctx");
    expect(go).not.toHaveBeenCalled();
  });

  it("goes straight to a universal link that is the scheme itself", () => {
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    openApp({
      id: "v1",
      route: "r",
      returnUrl: "myapp://x",
      query: {},
      loadSession: false,
      shared: false,
    });
    openApp({
      id: "v1",
      route: "r",
      appLinkUrl: "https://a.superwall.link/x",
      query: {},
      loadSession: false,
      shared: false,
    });
    expect(go.mock.calls).toEqual([["myapp://x"], ["https://a.superwall.link/x"]]);
  });

  it("dims only once iOS asks, lifts the dim on Cancel, and resolves cancelled", async () => {
    boot({ appLinkUrl: undefined });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    let result: string | undefined;
    void teleportPage(fakeSession().session)
      .returnToApp("closed")
      .then((value) => (result = value));
    expect(go).toHaveBeenLastCalledWith("myapp://superwall/return?reason=closed");
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();

    window.dispatchEvent(new Event("blur"));
    const dim = document.querySelector<HTMLElement>(".sw-teleport-dim");
    expect(dim?.dataset.state).toBe("open");
    expect(dim?.getAttribute("aria-hidden")).toBe("true");
    await settle(PROMPT_WAIT_MS * 4);
    expect(dim?.dataset.state).toBe("open");
    expect(result).toBeUndefined();

    window.dispatchEvent(new Event("focus"));
    expect(dim?.dataset.state).toBe("closing");
    await settle(ANSWER_WAIT_MS - 1);
    expect(result).toBeUndefined();
    await settle(1);
    expect(result).toBe("cancelled");
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
  });

  it("opens the app only once the page has focus back, as after Apple Pay closes", async () => {
    boot({ appLinkUrl: undefined });
    vi.mocked(document.hasFocus).mockReturnValue(false);
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const result = teleportPage(fakeSession().session).returnToApp("purchased");
    window.dispatchEvent(new Event("blur"));
    await settle(FOCUS_WAIT_MS - 1);
    expect(go).not.toHaveBeenCalled();
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();

    window.dispatchEvent(new Event("focus"));
    expect(go).toHaveBeenLastCalledWith("myapp://superwall/return?reason=purchased");
    window.dispatchEvent(new Event("blur"));
    expect(document.querySelector<HTMLElement>(".sw-teleport-dim")?.dataset.state).toBe("open");
    window.dispatchEvent(new Event("focus"));
    await settle(ANSWER_WAIT_MS);
    await expect(result).resolves.toBe("cancelled");
  });

  it("still opens the app when the page never gets focus back", async () => {
    boot({ appLinkUrl: undefined });
    vi.mocked(document.hasFocus).mockReturnValue(false);
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const result = teleportPage(fakeSession().session).returnToApp("closed");
    await settle(FOCUS_WAIT_MS);
    expect(go).toHaveBeenLastCalledWith("myapp://superwall/return?reason=closed");
    await settle(PROMPT_WAIT_MS);
    await expect(result).resolves.toBe("no_app");
  });

  it("lifts the dim on Open and resolves opened once the app comes up", async () => {
    boot({ appLinkUrl: undefined });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const result = teleportPage(fakeSession().session).returnToApp("closed");
    window.dispatchEvent(new Event("blur"));
    const dim = document.querySelector<HTMLElement>(".sw-teleport-dim");
    window.dispatchEvent(new Event("focus"));
    expect(dim?.dataset.state).toBe("closing");
    await settle(ANSWER_WAIT_MS / 2);
    setVisibility("hidden");
    await expect(result).resolves.toBe("opened");
  });

  it("never dims and resolves no_app when no prompt comes up", async () => {
    boot({ appLinkUrl: undefined });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    let result: string | undefined;
    void teleportPage(fakeSession().session)
      .returnToApp()
      .then((value) => (result = value));
    await settle(PROMPT_WAIT_MS - 1);
    expect(result).toBeUndefined();
    await settle(1);
    expect(result).toBe("no_app");
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
  });

  it("keeps the dim while Safari is backgrounded with the prompt still up", async () => {
    boot({ appLinkUrl: undefined });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    let result: string | undefined;
    void teleportPage(fakeSession().session)
      .returnToApp("closed")
      .then((value) => (result = value));
    window.dispatchEvent(new Event("blur"));
    setVisibility("hidden");
    window.dispatchEvent(new Event("pagehide"));
    await settle(ANSWER_WAIT_MS * 2);
    setVisibility("visible");
    expect(result).toBeUndefined();
    expect(document.querySelector(".sw-teleport-dim")?.getAttribute("data-state")).toBe("open");
    window.dispatchEvent(new Event("focus"));
    await settle(ANSWER_WAIT_MS);
    expect(result).toBe("cancelled");
  });

  it.each([
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/140.0 Mobile/15E148 Safari/605.1.15",
  ])(
    "never dims in a browser other than Safari, and still reads the answer (%s)",
    async (agent) => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
      boot({ appLinkUrl: undefined });
      vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
      const result = teleportPage(fakeSession().session).returnToApp("closed");
      window.dispatchEvent(new Event("blur"));
      expect(document.querySelector(".sw-teleport-dim")).toBeNull();
      window.dispatchEvent(new Event("focus"));
      await settle(ANSWER_WAIT_MS);
      await expect(result).resolves.toBe("cancelled");
      expect(document.querySelector(".sw-teleport-dim")).toBeNull();
    },
  );

  it("resolves opened when the scheme opens the app with no prompt", async () => {
    boot({ appLinkUrl: undefined });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const result = teleportPage(fakeSession().session).returnToApp();
    window.dispatchEvent(new Event("pagehide"));
    await expect(result).resolves.toBe("opened");
    await settle(PROMPT_WAIT_MS + ANSWER_WAIT_MS);
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
  });

  it("reads only the window's own focus, and only the first answer to its prompt", async () => {
    boot({ appLinkUrl: undefined });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    let result: string | undefined;
    void teleportPage(fakeSession().session)
      .returnToApp()
      .then((value) => (result = value));
    const field = document.body.appendChild(document.createElement("input"));
    window.dispatchEvent(new Event("focus"));
    field.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    await settle(PROMPT_WAIT_MS / 2);
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("blur"));
    field.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    const dims = document.querySelectorAll<HTMLElement>(".sw-teleport-dim");
    expect(dims).toHaveLength(1);
    expect(dims[0]?.dataset.state).toBe("open");
    window.dispatchEvent(new Event("focus"));
    await settle(ANSWER_WAIT_MS - 10);
    window.dispatchEvent(new Event("focus"));
    setVisibility("hidden");
    setVisibility("visible");
    await settle(10);
    expect(result).toBe("opened");
    field.remove();
  });

  it("opens through the universal link with no dim, and dims only for the scheme after it", async () => {
    boot();
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const opened = teleportPage(fakeSession().session).returnToApp("closed");
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
    setVisibility("hidden");
    await settle(APP_OPEN_WAIT_MS);
    await expect(opened).resolves.toBe("opened");
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
    expect(go).toHaveBeenCalledTimes(1);

    setVisibility("visible");
    const cancelled = teleportPage(fakeSession().session).returnToApp("closed");
    await settle(APP_OPEN_WAIT_MS);
    expect(go).toHaveBeenLastCalledWith("myapp://superwall/return?reason=closed");
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
    window.dispatchEvent(new Event("blur"));
    expect(document.querySelector(".sw-teleport-dim")).not.toBeNull();
    window.dispatchEvent(new Event("focus"));
    await settle(ANSWER_WAIT_MS);
    await expect(cancelled).resolves.toBe("cancelled");
  });

  it("resolves no_app for a universal link that doesn't open without a scheme, a page without a link, or no teleport", async () => {
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    boot({ returnUrl: undefined });
    const unopened = teleportPage(fakeSession().session).returnToApp();
    await settle(APP_OPEN_WAIT_MS);
    await expect(unopened).resolves.toBe("no_app");
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
    boot({ returnUrl: undefined, appLinkUrl: undefined });
    await expect(teleportPage(fakeSession().session).returnToApp()).resolves.toBe("no_app");
    await expect(teleportPage(fakeSession({ teleport: null }).session).returnToApp()).resolves.toBe(
      "no_app",
    );
  });

  it("dims when Return to App is tapped on the confirmation screen and its link is the scheme", async () => {
    boot({ appLinkUrl: undefined });
    api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    await teleportPage(fakeSession().session).completePurchase("ctx");
    const back = document.querySelector<HTMLAnchorElement>("a.sw-teleport-primary");
    expect(back?.getAttribute("href")).toBe(
      "myapp://superwall/return?reason=purchased&checkout_context_id=ctx&should_dismiss=true",
    );
    back?.addEventListener("click", (event) => event.preventDefault());
    back?.click();
    expect(go).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("blur"));
    expect(document.querySelector(".sw-teleport-dim")?.getAttribute("data-state")).toBe("open");
    window.dispatchEvent(new Event("focus"));
    expect(document.querySelector(".sw-teleport-dim")?.getAttribute("data-state")).toBe("closing");
  });

  it("falls back to the scheme a second after Return to App follows the universal link", async () => {
    boot();
    api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    await teleportPage(fakeSession().session).completePurchase("ctx");
    const back = document.querySelector<HTMLAnchorElement>("a.sw-teleport-primary");
    back?.addEventListener("click", (event) => event.preventDefault());
    back?.click();
    expect(document.querySelector(".sw-teleport-dim")).toBeNull();
    await settle(APP_OPEN_WAIT_MS);
    expect(go).toHaveBeenLastCalledWith(
      "myapp://superwall/return?reason=purchased&checkout_context_id=ctx&should_dismiss=true",
    );
    window.dispatchEvent(new Event("blur"));
    expect(document.querySelector(".sw-teleport-dim")).not.toBeNull();
  });

  it("points at Open with the back caption only once the prompt is up, and fades it with the dim", async () => {
    boot({ appLinkUrl: undefined });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    void teleportPage(fakeSession().session).returnToApp("closed");
    expect(document.querySelector(".sw-teleport-dim-hint")).toBeNull();
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("blur"));
    const dim = document.querySelector<HTMLElement>(".sw-teleport-dim");
    const hints = dim?.querySelectorAll<HTMLElement>(".sw-teleport-dim-hint");
    expect(hints).toHaveLength(1);
    const hint = hints?.[0];
    expect(hint?.dir).toBe("ltr");
    expect(hint?.querySelector("svg.sw-teleport-dim-arrow")).not.toBeNull();
    expect(hint?.textContent).toBe("Tap to go back to the app");
    window.dispatchEvent(new Event("focus"));
    expect(dim?.dataset.state).toBe("closing");
    expect(hint?.parentElement).toBe(dim);
  });

  it("returns after a failed payment with reason=failed, captioned as a back", () => {
    boot({ appLinkUrl: undefined });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    void teleportPage(fakeSession().session).returnToApp("failed");
    expect(go).toHaveBeenLastCalledWith("myapp://superwall/return?reason=failed");
    window.dispatchEvent(new Event("blur"));
    const hint = document.querySelector<HTMLElement>(".sw-teleport-dim-hint");
    expect(hint?.textContent).toBe("Tap to go back to the app");
  });

  it("captions a return with no reason as a back, in the device's language and direction", () => {
    boot({ appLinkUrl: undefined });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    void teleportPage(fakeSession({ device: { deviceLocale: "he_IL" } }).session).returnToApp();
    window.dispatchEvent(new Event("blur"));
    const hint = document.querySelector<HTMLElement>(".sw-teleport-dim-hint");
    expect(hint?.dir).toBe("rtl");
    expect(hint?.textContent).toBe("הקישו כדי לחזור לאפליקציה");
  });

  it("never points at a prompt that didn't come up", async () => {
    boot({ appLinkUrl: undefined });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const result = teleportPage(fakeSession().session).returnToApp("closed");
    await settle(PROMPT_WAIT_MS);
    await expect(result).resolves.toBe("no_app");
    window.dispatchEvent(new Event("blur"));
    expect(document.querySelector(".sw-teleport-dim-hint")).toBeNull();
  });

  it("captions the scheme after a direct completion as redeeming the purchase", async () => {
    boot();
    api({ "checkout/session/complete": {} });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    await teleportPage(
      fakeSession({ teleport: { route: "checkout", completion: "direct" } }).session,
    ).completePurchase("ctx");
    await settle(APP_OPEN_WAIT_MS);
    window.dispatchEvent(new Event("blur"));
    expect(document.querySelector(".sw-teleport-dim-hint")?.textContent).toBe(
      "You're all set.\nTap to go back to the app",
    );
  });

  it("shows the confirmation the moment the shopper answers a direct completion, once, and when no prompt came up", async () => {
    const direct = () =>
      teleportPage(fakeSession({ teleport: { route: "checkout", completion: "direct" } }).session);
    boot({ appLinkUrl: undefined });
    api({ "checkout/session/complete": {} });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    window.dispatchEvent(new Event("focus"));
    await settle(ANSWER_WAIT_MS);
    document.body.replaceChildren();

    const cancelled = direct();
    await cancelled.completePurchase("ctx");
    window.dispatchEvent(new Event("blur"));
    expect(document.querySelector(".sw-teleport[role=status]")).toBeNull();
    window.dispatchEvent(new Event("focus"));
    expect(document.querySelector(".sw-teleport-title")?.textContent).toBe("You're all set");
    expect(document.querySelector("a.sw-teleport-primary")).not.toBeNull();
    await settle(ANSWER_WAIT_MS);

    expect(await cancelled.whenUnsettled()).toBe(false);
    await settle(PROMPT_WAIT_MS);
    expect(document.querySelectorAll(".sw-teleport-title")).toHaveLength(1);

    document.body.replaceChildren();
    api({ "checkout/session/complete": {} });
    await direct().completePurchase("ctx");
    await settle(PROMPT_WAIT_MS);
    expect(document.querySelector(".sw-teleport-title")?.textContent).toBe("You're all set");

    document.body.replaceChildren();
    api({ "checkout/session/complete": {} });
    await direct().completePurchase("ctx");
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    setVisibility("hidden");
    await settle(ANSWER_WAIT_MS);
    expect(document.querySelectorAll(".sw-teleport-title")).toHaveLength(1);
  });

  it("captions Return to App on the confirmation screen as redeeming the purchase", async () => {
    boot({ appLinkUrl: undefined });
    api({ "checkout/session/complete": {} });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    await teleportPage(fakeSession({ device: { deviceLocale: "de_DE" } }).session).completePurchase(
      "ctx",
    );
    const back = document.querySelector<HTMLAnchorElement>("a.sw-teleport-primary");
    back?.addEventListener("click", (event) => event.preventDefault());
    back?.click();
    window.dispatchEvent(new Event("blur"));
    expect(document.querySelector(".sw-teleport-dim-hint")?.textContent).toBe(
      "Fertig.\nTippe, um zur App zurückzukehren",
    );
  });

  it("resolves each return with how it went", async () => {
    boot({ appLinkUrl: undefined });
    api({});
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);

    const cancelled = teleportPage(fakeSession().session).returnToApp("closed");
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    await settle(ANSWER_WAIT_MS);
    await expect(cancelled).resolves.toBe("cancelled");

    const unopened = teleportPage(fakeSession().session).returnToApp();
    await settle(PROMPT_WAIT_MS);
    await expect(unopened).resolves.toBe("no_app");

    boot();
    const opened = teleportPage(fakeSession().session).returnToApp("closed");
    setVisibility("hidden");
    await settle(APP_OPEN_WAIT_MS);
    await expect(opened).resolves.toBe("opened");
  });

  it("settles a return after a purchase, direct or from Return to App", async () => {
    boot({ appLinkUrl: undefined });
    api({ "checkout/session/complete": [{}, {}] });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);

    const direct = teleportPage(
      fakeSession({ teleport: { route: "checkout", completion: "direct" } }).session,
    );
    await direct.completePurchase("ctx");
    expect(direct.returning()).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    expect(direct.returning()).toBe(false);

    const screen = teleportPage(fakeSession().session);
    await screen.completePurchase("ctx");
    const back = document.querySelector<HTMLAnchorElement>("a.sw-teleport-primary");
    back?.addEventListener("click", (event) => event.preventDefault());
    back?.click();
    expect(screen.returning()).toBe(true);
    await settle(PROMPT_WAIT_MS);
    expect(screen.returning()).toBe(false);
  });

  it("returns without a public key, and resolves no_app when there is no link to return through", async () => {
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    boot({ appLinkUrl: undefined });
    api({ "checkout/session/complete": {} });

    const unkeyed = teleportPage(
      fakeSession({ device: { publicApiKey: "" } }).session,
    ).returnToApp();
    await settle(PROMPT_WAIT_MS);
    await expect(unkeyed).resolves.toBe("no_app");

    boot({ appLinkUrl: undefined, returnUrl: undefined });
    await expect(teleportPage(fakeSession().session).returnToApp()).resolves.toBe("no_app");
    const page = teleportPage(
      fakeSession({ teleport: { route: "checkout", completion: "direct" } }).session,
    );
    await page.completePurchase("ctx");
    expect(page.returning()).toBe(false);
    expect(document.querySelector(".sw-teleport[role=status]")).not.toBeNull();
  });

  it("is returning from the hand-off until the last return settles", async () => {
    boot({ appLinkUrl: undefined });
    vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const teleporter = teleportPage(fakeSession().session);
    const changes = vi.fn();
    teleporter.subscribe(changes);
    expect(teleporter.returning()).toBe(false);

    const first = teleporter.returnToApp("closed");
    expect(teleporter.returning()).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("blur"));
    const second = teleporter.returnToApp("closed");
    expect(changes).toHaveBeenCalledTimes(1);
    await settle(PROMPT_WAIT_MS);
    await second;
    expect(teleporter.returning()).toBe(true);
    window.dispatchEvent(new Event("focus"));
    await settle(ANSWER_WAIT_MS);
    await expect(first).resolves.toBe("cancelled");
    expect(teleporter.returning()).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);

    boot({ appLinkUrl: undefined, returnUrl: undefined });
    const none = teleportPage(fakeSession().session);
    await none.returnToApp();
    expect(none.returning()).toBe(false);
  });

  it("navigates the page itself", () => {
    pageNavigation.assign("#teleport");
    expect(window.location.hash).toBe("#teleport");
    pageNavigation.replace("#replaced");
    expect(window.location.hash).toBe("#replaced");
  });
});

describe("the link and the flow state", () => {
  it("keeps a tapped product already in the link, and names none for a route", () => {
    const url = new URL(checkoutUrlFor("https://a.app/sw-teleport/1?sw_ref=first", "second"));
    expect(url.searchParams.get("sw_ref")).toBe("first");
    expect(new URLSearchParams(url.hash.slice(1)).get("ref")).toBe("second");
    expect(
      new URLSearchParams(new URL(checkoutUrlFor("https://a.app/x", undefined)).hash.slice(1)).has(
        "ref",
      ),
    ).toBe(false);
  });

  it("carries the tap's prepaid-card rule in the fragment, and none when the tap set none", () => {
    const hash = (url: string) => new URLSearchParams(new URL(url).hash.slice(1));
    expect(
      hash(checkoutUrlFor("https://a.app/x", "card", undefined, undefined, "block")).get("p"),
    ).toBe("block");
    expect(hash(checkoutUrlFor("https://a.app/x", "card")).has("p")).toBe(false);
  });

  it("carries every query value but the stack", () => {
    expect(flowQuery({ entries: () => ({ sw_nav: "index,goal", goal: "sleep" }) })).toEqual({
      goal: "sleep",
    });
    expect(flowQuery(null)).toEqual({});
  });
});

const fakeUser = (initial: Record<string, unknown> = {}) => {
  let user: Record<string, unknown> = { ...initial };
  const written: Record<string, unknown>[] = [];
  const handlers = new Set<() => void>();
  const target: TeleportUser = {
    getSnapshot: () => ({ user }) as ReturnType<TeleportUser["getSnapshot"]>,
    setUserAttributes: (attributes) => {
      written.push({ ...attributes });
      user = { ...user, ...attributes };
    },
    on: ((event: string, handler: () => void) => {
      if (event !== "template_variables") return () => undefined;
      handlers.add(handler);
      return () => handlers.delete(handler);
    }) as TeleportUser["on"],
  };
  const hostSends = (next: Record<string, unknown>) => {
    user = { ...next };
    for (const handler of handlers) handler();
  };
  return { target, written, hostSends, listeners: () => handlers.size };
};

describe("the flow the app saved for a teleport", () => {
  const linkBoot = { id: "v1:tp", route: "checkout", query: {}, loadSession: true, shared: false };

  it("fills in the answers the page doesn't have yet, and leaves the ones it has", async () => {
    const calls = api({
      "checkout/teleport/session/read": {
        session: { query: { goal: "sleep", level: "new", sw_nav: "index" } },
      },
    });
    const writes: unknown[] = [];
    const store = {
      get: (key: string) => (key === "level" ? "old" : null),
      set: (patch: Record<string, string>) => writes.push(patch),
    };

    await restoreTeleportSession(linkBoot, "pk_test", store, fakeUser().target);

    expect(calls[0]).toMatchObject({
      path: "checkout/teleport/session/read",
      body: { teleportId: "v1:tp" },
    });
    expect(calls[0]?.init.headers).toMatchObject({ Authorization: "Bearer pk_test" });
    expect(writes).toEqual([{ goal: "sleep" }]);
  });

  it("writes nothing when the saved flow adds nothing", async () => {
    api({ "checkout/teleport/session/read": {} });
    const set = vi.fn();
    const user = fakeUser();
    const stop = await restoreTeleportSession(
      linkBoot,
      "pk_test",
      { get: () => null, set },
      user.target,
    );
    expect(set).not.toHaveBeenCalled();
    expect(user.written).toEqual([]);
    expect(user.listeners()).toBe(0);
    stop();
  });

  it("keeps the page as it is when the saved flow cannot be read", async () => {
    api({ "checkout/teleport/session/read": new Response("{}", { status: 404 }) });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const set = vi.fn();
    const user = fakeUser();
    await restoreTeleportSession(linkBoot, "pk_test", { get: () => null, set }, user.target);
    expect(set).not.toHaveBeenCalled();
    expect(user.written).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "Reading the flow the app saved for this teleport failed:",
      expect.any(Error),
    );
  });

  it("gives the user the email and attributes the teleport stored", async () => {
    api({
      "checkout/teleport/session/read": {
        session: { query: {} },
        email: "shopper@example.com",
        userAttributes: { plan: "family", kids: 2, premium: false },
      },
    });
    const user = fakeUser();
    await restoreTeleportSession(
      linkBoot,
      "pk_test",
      { get: () => null, set: vi.fn() },
      user.target,
    );
    expect(user.written).toEqual([
      { plan: "family", kids: 2, premium: false, email: "shopper@example.com" },
    ]);
  });

  it("never overwrites what the user already has, and fills only the empty keys", async () => {
    api({
      "checkout/teleport/session/read": {
        email: "stored@example.com",
        userAttributes: { plan: "family", name: "Stored", nickname: "Kid" },
      },
    });
    const user = fakeUser({ email: "typed@example.com", plan: "", name: "Page", nickname: null });
    await restoreTeleportSession(
      linkBoot,
      "pk_test",
      { get: () => null, set: vi.fn() },
      user.target,
    );
    expect(user.written).toEqual([{ plan: "family", nickname: "Kid" }]);
  });

  it("takes the stored email over an email attribute", async () => {
    api({
      "checkout/teleport/session/read": {
        email: "identity@example.com",
        userAttributes: { email: "attribute@example.com" },
      },
    });
    const user = fakeUser();
    await restoreTeleportSession(
      linkBoot,
      "pk_test",
      { get: () => null, set: vi.fn() },
      user.target,
    );
    expect(user.written).toEqual([{ email: "identity@example.com" }]);
  });

  it("drops an empty email and attributes that aren't flat values", async () => {
    api({
      "checkout/teleport/session/read": {
        email: "",
        userAttributes: { plan: "family", nested: { a: 1 }, list: [1], none: null, level: "x" },
      },
    });
    const user = fakeUser();
    await restoreTeleportSession(
      linkBoot,
      "pk_test",
      { get: () => null, set: vi.fn() },
      user.target,
    );
    expect(user.written).toEqual([{ plan: "family", level: "x" }]);
  });

  it("ignores attributes that aren't a record", async () => {
    api({ "checkout/teleport/session/read": { userAttributes: ["plan"] } });
    const user = fakeUser();
    const stop = await restoreTeleportSession(
      linkBoot,
      "pk_test",
      { get: () => null, set: vi.fn() },
      user.target,
    );
    expect(user.written).toEqual([]);
    expect(user.listeners()).toBe(0);
    stop();
  });

  it("fills the email again when the host's variables leave it empty, until stopped", async () => {
    api({ "checkout/teleport/session/read": { email: "shopper@example.com" } });
    const user = fakeUser();
    const stop = await restoreTeleportSession(
      linkBoot,
      "pk_test",
      { get: () => null, set: vi.fn() },
      user.target,
    );
    user.hostSends({});
    user.hostSends({ email: "host@example.com" });
    expect(user.written).toEqual([
      { email: "shopper@example.com" },
      { email: "shopper@example.com" },
    ]);
    stop();
    user.hostSends({});
    expect(user.written).toHaveLength(2);
  });
});

describe("the teleport's presentation, as paywall.js keeps it", () => {
  it("prepares on open under the SDK's presentation id, parks on close, and re-prepares for a new trial offer", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
    });
    const { session, events, fire } = fakeSession();
    const teleporter = appTeleport(session);
    const detach = attach(session);
    await settle();
    const creates = () => calls.filter((call) => call.path === "checkout/teleport");
    expect(creates()).toHaveLength(1);

    fire("paywall_open", { id: "pres-1" });
    await settle();
    expect(creates()).toHaveLength(2);
    expect(creates()[1]?.body).toMatchObject({ presentationId: "pres-1" });

    fire("template_substitutions_prefix");
    await settle();
    expect(creates()).toHaveLength(3);
    expect(creates()[2]?.body).toMatchObject({ presentationId: "pres-1" });

    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    fire("paywall_close");
    expect(events().slice(-1)).toEqual(["open_url_external"]);
    expect(teleporter.inFlight()).toBe(false);
    expect(events()).not.toContain("stripe_checkout_abandon");

    detach();
    fire("paywall_open", { id: "pres-2" });
    await settle();
    expect(creates()).toHaveLength(3);
    teleporter.refreshIntroductoryOffer();
    teleporter.beginPresentation();
    expect(teleporter.inFlight()).toBe(false);
  });

  it("checks at once when the app comes back to the foreground, waiting or parked", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
    });
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    attach(session);
    await settle();
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    const statuses = () => calls.filter((call) => call.path === "checkout/teleport/status").length;

    setVisibility("hidden");
    expect(statuses()).toBe(0);
    setVisibility("visible");
    await settle();
    expect(statuses()).toBe(1);

    teleporter.cancel();
    await settle();
    setVisibility("visible");
    await settle();
    expect(statuses()).toBe(2);
  });
});

describe("why a waiting teleport was abandoned", () => {
  const begun = (reference = "card") => {
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    attach(session);
    const attempt: PurchaseAttempt = {
      origin: "hero",
      originSource: "data_attribute",
      checkout: "teleport",
    };
    return { session, teleporter, attempt, reference };
  };

  it("reports the waiting screen's Cancel under its own origin, opened by the teleport's button", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { teleporter, attempt } = begun();
    await settle();
    const outcome = teleporter.begin({ productReference: "card", query: {}, attempt });
    await settle(1_500);
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".sw-teleport button")].at(-1);
    cancel?.click();

    await expect(outcome).resolves.toBe("abandoned");
    expect(attempt).toMatchObject({
      origin: "sw_teleport_cancel",
      originSource: "framework",
      openedBy: "hero",
      abandonReason: "cancel",
    });
  });

  it("keeps the teleport's origin when the shopper reopens it with Continue", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { teleporter, attempt } = begun();
    await settle();
    void teleporter.begin({ productReference: "card", query: {}, attempt });
    await settle(1_500);
    document.querySelector<HTMLButtonElement>(".sw-teleport button")?.click();
    await settle();

    expect(attempt).toEqual({
      origin: "hero",
      originSource: "data_attribute",
      checkout: "teleport",
    });
    teleporter.cancel();
  });

  it("says the shopper came back unpaid once the grace after a return runs out", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { teleporter, attempt } = begun();
    const outcome = teleporter.begin({ productReference: "card", query: {}, attempt });
    await settle();
    teleporter.handleReturn();
    await settle(20_000);

    await expect(outcome).resolves.toBe("abandoned");
    expect(attempt).toMatchObject({ origin: "hero", abandonReason: "returned_unpaid" });
    expect(attempt.openedBy).toBeUndefined();
  });

  it("says the teleport expired when the backend reports it", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "expired" } });
    const { teleporter, attempt } = begun();
    const outcome = teleporter.begin({ productReference: "card", query: {}, attempt });
    await settle();
    await settle(2_000);

    await expect(outcome).resolves.toBe("abandoned");
    expect(attempt).toMatchObject({ origin: "hero", abandonReason: "expired" });
  });

  it("says the teleport expired when it runs past its time limit", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { teleporter, attempt } = begun();
    const outcome = teleporter.begin({ productReference: "card", query: {}, attempt });
    await settle();
    await settle(TELEPORT_TTL_MS + 5_000);

    await expect(outcome).resolves.toBe("abandoned");
    expect(attempt.abandonReason).toBe("expired");
  });

  it("says the teleport was replaced when a tap opens another route", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { teleporter, attempt } = begun();
    const first = teleporter.begin({ productReference: "card", query: {}, attempt });
    await settle();
    const second = teleporter.begin({ route: "other", productReference: "card", query: {} });
    await settle();

    await expect(first).resolves.toBe("abandoned");
    expect(attempt.abandonReason).toBe("replaced");
    teleporter.cancel();
    await second;
  });

  it("says the trial offer changed when the open teleport couldn't move to it", async () => {
    api({
      "checkout/teleport": [created, { teleportId: "v1:tp2", url: "https://acme.superwall.app/x" }],
      "checkout/teleport/status": { status: "pending" },
      "checkout/teleport/introductory-offer": { updated: false },
    });
    const trial = { eligible: false };
    const { session } = fakeSession({ trial });
    const teleporter = appTeleport(session);
    const attempt: PurchaseAttempt = { origin: "hero", checkout: "teleport" };
    const first = teleporter.begin({ productReference: "card", query: {}, attempt });
    await settle();
    trial.eligible = true;
    const second = teleporter.begin({ productReference: "card", query: {} });
    await settle();

    await expect(first).resolves.toBe("abandoned");
    expect(attempt.abandonReason).toBe("offer_changed");
    teleporter.cancel();
    await second;
  });
});

describe("a trial offer that changes while the browser is open", () => {
  it("moves the open teleport to it and reopens the same tab, with the offer in the link, and a later tap reopens it again", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "pending" },
      "checkout/teleport/introductory-offer": { updated: true },
    });
    const trial = { eligible: false };
    const { session, posted } = fakeSession({ trial });
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(new URLSearchParams(new URL(String(posted.at(-1)?.url)).hash.slice(1)).get("t")).toBe(
      "0",
    );

    trial.eligible = true;
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(
      calls.find((call) => call.path === "checkout/teleport/introductory-offer")?.body,
    ).toEqual({ teleportId: "v1:tp", hasIntroductoryOffer: true });
    expect(calls.filter((call) => call.path === "checkout/teleport")).toHaveLength(1);
    expect(new URLSearchParams(new URL(String(posted.at(-1)?.url)).hash.slice(1)).get("t")).toBe(
      "1",
    );

    const opens = () => posted.filter((message) => message.event_name === "open_url_external");
    const before = opens().length;
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(opens()).toHaveLength(before + 1);
    teleporter.cancel();
  });

  it("gives up the open teleport for a new one when the server can't move it", async () => {
    const calls = api({
      "checkout/teleport": [created, { teleportId: "v1:tp2", url: "https://acme.superwall.app/x" }],
      "checkout/teleport/status": { status: "pending" },
      "checkout/teleport/introductory-offer": [{ updated: false }, new Error("offline")],
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const trial = { eligible: false };
    const { session, events, posted } = fakeSession({ trial });
    const teleporter = appTeleport(session);
    const first = teleporter.begin({ productReference: "card", query: {} });
    await settle();

    trial.eligible = true;
    const second = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    await expect(first).resolves.toBe("abandoned");
    expect(calls.filter((call) => call.path === "checkout/teleport")).toHaveLength(2);
    expect(events().filter((name) => name === "open_url_external")).toHaveLength(2);
    expect(
      posted
        .filter((message) => message.event_name === "open_url_external")
        .map((message) => message.teleport_id),
    ).toEqual(["v1:tp", "v1:tp2"]);

    trial.eligible = false;
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(warn).toHaveBeenCalledWith(
      "Moving the teleport to the current trial offer failed:",
      expect.any(Error),
    );
    teleporter.cancel();
    await expect(second).resolves.toBe("abandoned");
  });
});

describe("a parked teleport", () => {
  it("credits a payment found on the next tap without opening the browser again", async () => {
    api({
      "checkout/teleport": created,
      "checkout/teleport/status": { status: "claimed", checkoutContextId: "ctx_p" },
      "checkout/status": { status: "completed" },
    });
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    await settle();
    const opens = events().filter((name) => name === "open_url_external").length;

    const outcome = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    await expect(outcome).resolves.toBe("completed");
    expect(events().filter((name) => name === "open_url_external")).toHaveLength(opens);
    expect(events().at(-1)).toBe("stripe_checkout_complete");
  });

  it("reuses a teleport only for its own route: another route gets a teleport of its own", async () => {
    let made = 0;
    const calls = api({
      "checkout/teleport": () => {
        made += 1;
        return {
          teleportId: `v1:tp${made}`,
          url: `https://acme.superwall.app/sw-teleport/v1:tp${made}?sw_doc=x`,
        };
      },
      "checkout/teleport/status": { status: "pending" },
    });
    const { session, posted } = fakeSession();
    const teleporter = appTeleport(session);
    const routes = () =>
      calls
        .filter((call) => call.path === "checkout/teleport")
        .map((call) => (call.body as { route: string }).route);
    const opened = () =>
      posted
        .filter((message) => message.event_name === "open_url_external")
        .map((message) => new URL(String(message.url)).pathname);

    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    await settle();
    const before = routes().length;

    const plans = teleporter.begin({ route: "plans", query: {} });
    await settle();
    expect(routes().slice(before)).toContain("plans");
    const plansPath = opened().at(-1);
    expect(plansPath).not.toBe("/sw-teleport/v1:tp1");

    const card = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    await expect(plans).resolves.toBe("abandoned");
    expect(routes().at(-1)).toBe("checkout");
    expect(opened().at(-1)).not.toBe(plansPath);
    teleporter.cancel();
    await expect(card).resolves.toBe("abandoned");
  });

  it("starts a new teleport once the parked one closed, or its reuse window is over", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": [{ status: "pending" }, { status: "expired" }],
    });
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(calls.filter((call) => call.path === "checkout/teleport").length).toBeGreaterThan(1);
    teleporter.cancel();

    const stale = fakeSession();
    const other = appTeleport(stale.session);
    void other.begin({ productReference: "card", query: {} });
    await settle();
    other.cancel();
    await settle(TELEPORT_TTL_MS + 1_000);
    const before = calls.filter((call) => call.path === "checkout/teleport").length;
    void other.begin({ productReference: "card", query: {} });
    await settle();
    expect(calls.filter((call) => call.path === "checkout/teleport").length).toBeGreaterThan(
      before,
    );
    other.cancel();
  });

  it("keeps checking for a late payment through failures, slows down, and asks nothing without a key", async () => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": [new Error("offline"), { status: "pending" }],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    await settle(16_000);
    const early = calls.filter((call) => call.path === "checkout/teleport/status").length;
    expect(early).toBeGreaterThanOrEqual(7);
    await settle(20_000);
    const later = calls.filter((call) => call.path === "checkout/teleport/status").length - early;
    expect(later).toBe(4);
    await settle(10 * 60 * 1000);
    const done = calls.filter((call) => call.path === "checkout/teleport/status").length;
    await settle(60_000);
    expect(calls.filter((call) => call.path === "checkout/teleport/status").length).toBe(done);
  });
});

describe("the teleport page's presentation", () => {
  it("shows the paid screen at boot for a teleport already paid, and reloads an expired one from its lookup", async () => {
    boot({ loadSession: true });
    window.history.replaceState(null, "", "/sw-teleport/v1:tp?sw_boot=a&sw_sig=b&x=1#ref=card");
    api({ "checkout/teleport/status": { status: "completed", checkoutContextId: "ctx" } });
    const paid = fakeSession();
    const teleporter = teleportPage(paid.session);
    attach(paid.session);
    await settle();
    expect(teleporter.getStatus()).toEqual({
      status: "completed",
      paidElsewhere: false,
      productReference: "card",
    });
    expect(document.querySelector(".sw-teleport-body")?.textContent).toBe(
      "Your purchase is complete.",
    );
    await expect(teleporter.checkSettled()).resolves.toBe(true);

    document.querySelectorAll(".sw-teleport").forEach((node) => node.remove());
    api({ "checkout/teleport/status": { status: "expired" } });
    const replace = vi.spyOn(pageNavigation, "replace").mockImplementation(() => undefined);
    const expired = fakeSession();
    const other = teleportFor(expired.session);
    attach(expired.session);
    await settle();
    expect(replace).toHaveBeenCalledWith("http://localhost:3000/sw-teleport/v1:tp?x=1");
    expect(other.getStatus().status).toBe("arrived");
  });

  it("reloads an expired shared teleport from its lookup, though the presentation watch asked first", async () => {
    boot({ loadSession: true, shared: true });
    window.history.replaceState(null, "", "/sw-teleport/v1:tp?sw_boot=a&sw_sig=b&x=1#ref=card");
    api({ "checkout/teleport/status": { status: "expired" } });
    const replace = vi.spyOn(pageNavigation, "replace").mockImplementation(() => undefined);
    const { session } = fakeSession();
    const detach = attach(session);
    await settle();
    expect(replace).toHaveBeenCalledWith("http://localhost:3000/sw-teleport/v1:tp?x=1");
    detach();
  });

  it("reloads a page from its lookup when it comes back into view after its teleport expired", async () => {
    boot();
    window.history.replaceState(null, "", "/sw-teleport/v1:tp?sw_boot=a&sw_sig=b&x=1#ref=card");
    const calls = api({ "checkout/teleport/status": { status: "expired" } });
    const replace = vi.spyOn(pageNavigation, "replace").mockImplementation(() => undefined);
    const { session } = fakeSession();
    const teleporter = teleportPage(session);
    attach(session);
    await settle();
    expect(calls).toHaveLength(0);
    setVisibility("hidden");
    setVisibility("visible");
    await settle();
    expect(replace).toHaveBeenCalledExactlyOnceWith("http://localhost:3000/sw-teleport/v1:tp?x=1");
    expect(teleporter.getStatus().status).toBe("arrived");
    await expect(teleporter.whenUnsettled()).resolves.toBe(false);
    setVisibility("visible");
    await settle();
    expect(calls).toHaveLength(1);
    expect(replace).toHaveBeenCalledOnce();
  });

  it("reloads a shared page from its lookup once its watch sees the teleport expire", async () => {
    boot({ shared: true });
    window.history.replaceState(null, "", "/sw-teleport/v1:tp?sw_boot=a&sw_sig=b&x=1");
    const calls = api({
      "checkout/teleport/status": [{ status: "claimed" }, { status: "expired" }],
    });
    const replace = vi.spyOn(pageNavigation, "replace").mockImplementation(() => undefined);
    const { session } = fakeSession();
    attach(session);
    await settle();
    expect(replace).not.toHaveBeenCalled();
    await settle(5_000);
    expect(replace).toHaveBeenCalledExactlyOnceWith("http://localhost:3000/sw-teleport/v1:tp?x=1");
    await settle(20_000);
    expect(calls).toHaveLength(2);
  });

  it("stops a tap on a shared page whose teleport expired and reloads it from its lookup", async () => {
    boot({ shared: true });
    window.history.replaceState(null, "", "/sw-teleport/v1:tp?sw_boot=a&sw_sig=b&x=1");
    api({ "checkout/teleport/status": { status: "expired" } });
    const replace = vi.spyOn(pageNavigation, "replace").mockImplementation(() => undefined);
    const teleporter = teleportPage(fakeSession().session);
    await expect(teleporter.whenUnsettled()).resolves.toBe(false);
    expect(replace).toHaveBeenCalledExactlyOnceWith("http://localhost:3000/sw-teleport/v1:tp?x=1");
    expect(teleporter.getStatus().status).toBe("arrived");
  });

  it("watches a shared presentation and switches to the paid screen once paid elsewhere", async () => {
    boot({ shared: true });
    const calls = api({
      "checkout/teleport/status": [
        { status: "pending" },
        { status: "pending" },
        { status: "completed", checkoutContextId: "ctx" },
      ],
    });
    const { session } = fakeSession();
    const teleporter = teleportFor(session);
    const detach = attach(session);
    await settle();
    expect(calls).toHaveLength(1);
    await settle(5_000);
    expect(teleporter.getStatus().status).toBe("arrived");
    setVisibility("hidden");
    await settle(5_000);
    expect(calls).toHaveLength(2);
    setVisibility("visible");
    await settle();
    expect(teleporter.getStatus()).toMatchObject({ status: "completed", paidElsewhere: true });
    expect(document.querySelector(".sw-teleport-body")?.textContent).toMatch(/another/i);
    await settle(5_000);
    expect(calls).toHaveLength(3);
    detach();
  });

  it("checks a shared presentation before a tap, behind a loader only when slow", async () => {
    boot({ shared: true });
    let answer: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      ),
    );
    const { session } = fakeSession();
    const teleporter = teleportPage(session);
    const loading: boolean[] = [];
    const unsubscribe = subscribeLoading((value) => loading.push(value));

    const tap = teleporter.whenUnsettled();
    await settle(200);
    expect(loading).toEqual([true]);
    answer?.(new Response(JSON.stringify({ status: "pending" })));
    await expect(tap).resolves.toBe(true);
    expect(loading).toEqual([true, false]);
    await expect(teleporter.whenUnsettled()).resolves.toBe(true);

    await settle(7_000);
    const slow = teleporter.whenUnsettled();
    await settle(1_500);
    await expect(slow).resolves.toBe(true);

    await settle(7_000);
    const paidTap = teleporter.whenUnsettled();
    answer?.(new Response(JSON.stringify({ status: "completed", checkoutContextId: "c" })));
    await settle();
    await expect(paidTap).resolves.toBe(false);
    unsubscribe();
  });

  it("sends a tap on a paid page back to the app for a direct completion, and lets a lone page sell at once", async () => {
    boot();
    api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const direct = teleportPage(
      fakeSession({ teleport: { route: "checkout", completion: "direct" } }).session,
    );
    await expect(direct.whenUnsettled()).resolves.toBe(true);
    await direct.completePurchase("ctx");
    go.mockClear();
    await expect(direct.whenUnsettled()).resolves.toBe(false);
    expect(go).toHaveBeenCalledWith(
      "https://acme.superwall.link/app-link/superwall/return?reason=purchased&checkout_context_id=ctx&should_dismiss=true",
    );
  });

  it("logs a presentation check that fails", async () => {
    boot();
    api({ "checkout/teleport/status": new Error("offline") });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const teleporter = teleportPage(fakeSession().session);
    await expect(teleporter.checkSettled()).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(
      "Checking the teleport's presentation failed:",
      expect.any(Error),
    );
  });
});

describe("teleport races, as paywall.js settles them", () => {
  const hanging = (paths: string[], replies: Record<string, unknown> = {}) => {
    const answers = new Map<string, (value: Response) => void>();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (init.method === "GET") return new Response(null, { status: 204 });
        const path = new URL(url).pathname.replace(/^.*\/public\/v1\//, "");
        calls.push(path);
        if (paths.includes(path)) {
          return new Promise<Response>((resolve) => answers.set(path, resolve));
        }
        return new Response(JSON.stringify(replies[path] ?? created));
      }),
    );
    return {
      calls,
      answer: (path: string, body: unknown) =>
        answers.get(path)?.(new Response(JSON.stringify(body))),
    };
  };

  it("never opens a teleport the shopper left while its flow was being saved", async () => {
    hanging(["checkout/teleport/session"], { "checkout/teleport/status": { status: "pending" } });
    const { session, events, fire } = fakeSession();
    const teleporter = appTeleport(session);
    attach(session);
    await settle();
    void teleporter.begin({ productReference: "card", query: { essay: "x".repeat(3_000) } });
    await settle();
    fire("paywall_close");
    await settle(1_500);
    expect(events()).not.toContain("open_url_external");
  });

  it("shares one late-payment check between the timer and a tap", async () => {
    const { calls, answer } = hanging(["checkout/teleport/status"]);
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    await settle(2_000);
    const tap = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(calls.filter((path) => path === "checkout/teleport/status")).toHaveLength(1);
    answer("checkout/teleport/status", { status: "completed", checkoutContextId: "ctx" });
    await expect(tap).resolves.toBe("completed");
  });

  it("leaves a resumed teleport alone when the late-payment check it outlived answers", async () => {
    const held: ((response: Response) => void)[] = [];
    let hold = false;
    let reply: unknown = { status: "pending" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (init.method === "GET") return new Response(null, { status: 204 });
        const path = new URL(url).pathname.replace(/^.*\/public\/v1\//, "");
        if (path !== "checkout/teleport/status") return new Response(JSON.stringify(created));
        if (hold) return new Promise<Response>((resolve) => held.push(resolve));
        return new Response(JSON.stringify(reply));
      }),
    );
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    hold = true;
    await settle(2_000);
    expect(held).toHaveLength(1);
    const tap = teleporter.begin({ productReference: "card", query: {} });
    await settle(1_500);
    hold = false;
    const opened = events().filter((name) => name === "open_url_external").length;
    expect(opened).toBe(2);

    const abandons = () => events().filter((name) => name === "stripe_checkout_abandon").length;
    const before = abandons();
    held[0]?.(new Response(JSON.stringify({ status: "expired" })));
    await settle();
    expect(abandons()).toBe(before);

    reply = { status: "completed", checkoutContextId: "ctx" };
    await settle(2_000);
    await expect(tap).resolves.toBe("completed");
    expect(events()).toContain("stripe_checkout_complete");
  });

  it("reuses a parked teleport when its check can't tell, and checks a waiting one only once at a time", async () => {
    const { calls } = hanging(["checkout/teleport/status"]);
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ query: {} });
    await settle();
    teleporter.cancel();
    void teleporter.begin({ query: {} });
    await settle(1_500);
    expect(calls.filter((path) => path === "checkout/teleport")).toHaveLength(2);
    expect(events().filter((name) => name === "open_url_external")).toHaveLength(2);
    expect(events()).not.toContain("stripe_checkout_start");

    await settle(2_000);
    const back = teleporter.handleReturn("closed");
    await settle(250);
    await back;
    expect(calls.filter((path) => path === "checkout/teleport/status")).toHaveLength(2);
  });

  it("keeps a purchase that joins a navigation's trial-offer move as the teleport's own", async () => {
    const { answer } = hanging(["checkout/teleport/introductory-offer"], {
      "checkout/teleport/status": { status: "pending" },
    });
    const trial = { eligible: false };
    const { session } = fakeSession({ trial });
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    trial.eligible = true;
    void teleporter.begin({ productReference: "card", query: {} });
    const joined: PurchaseAttempt = {};
    void teleporter.begin({ productReference: "card", query: {}, attempt: joined });
    answer("checkout/teleport/introductory-offer", { updated: true });
    await settle();
    const later: PurchaseAttempt = {};
    void teleporter.begin({ productReference: "card", query: {}, attempt: later });
    expect(leadOf(later)).toBe(joined);
    teleporter.cancel();
  });

  it("gives a teleport up when its trial offer can't move and it was left meanwhile", async () => {
    const { answer } = hanging(["checkout/teleport/introductory-offer"], {
      "checkout/teleport/status": { status: "pending" },
    });
    const trial = { eligible: false };
    const { session } = fakeSession({ trial });
    const teleporter = appTeleport(session);
    const first = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    trial.eligible = true;
    const second = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    answer("checkout/teleport/introductory-offer", { updated: true });
    await expect(second).resolves.toBe("abandoned");
    await expect(first).resolves.toBe("abandoned");

    const changing = { eligible: false };
    const third = fakeSession({ trial: changing });
    const timing = appTeleport(third.session);
    const opened = timing.begin({ productReference: "card", query: {} });
    await settle();
    changing.eligible = true;
    const moving = timing.begin({ productReference: "card", query: {} });
    await settle();
    timing.cancel();
    await settle(1_500);
    await expect(moving).resolves.toBe("abandoned");
    await expect(opened).resolves.toBe("abandoned");
  });

  it("names no product to the SDK when a second tap swaps in one the store never delivered", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session, events } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    void teleporter.begin({ productReference: "missing", query: {} });
    expect(events().filter((name) => name === "stripe_checkout_start")).toHaveLength(1);
    teleporter.cancel();
  });

  it("draws the screen once however often the SDK asks", async () => {
    api({ "checkout/teleport": created, "checkout/teleport/status": { status: "pending" } });
    const { session } = fakeSession();
    const teleporter = appTeleport(session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    const first = teleporter.showWaitingScreen();
    const second = teleporter.showWaitingScreen();
    await settle(250);
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(document.querySelectorAll(".sw-teleport")).toHaveLength(1);
    teleporter.cancel();
  });

  it("keeps its own payment when the presentation check answers after it", async () => {
    boot({ shared: true });
    const { answer } = hanging(["checkout/teleport/status"], { "checkout/session/complete": {} });
    const teleporter = teleportPage(fakeSession().session);
    const check = teleporter.checkSettled();
    await teleporter.completePurchase("ctx");
    answer("checkout/teleport/status", { status: "completed", checkoutContextId: "ctx" });
    await expect(check).resolves.toBe(true);
    expect(teleporter.getStatus()).toEqual({ status: "completed", paidElsewhere: false });
    expect(document.querySelectorAll(".sw-teleport")).toHaveLength(1);
  });

  it("returns to the app from the paid screen through the universal link, then the scheme", async () => {
    boot();
    api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const teleporter = teleportPage(fakeSession().session);
    await teleporter.completePurchase("ctx");
    const link = document.querySelector<HTMLAnchorElement>("a.sw-teleport-primary");
    link?.addEventListener("click", (event) => event.preventDefault());
    link?.click();
    await settle(APP_OPEN_WAIT_MS);
    expect(go).toHaveBeenLastCalledWith(
      "myapp://superwall/return?reason=purchased&checkout_context_id=ctx&should_dismiss=true",
    );
  });
});

describe("a parked teleport on the next tap", () => {
  const parkedThen = async (status: unknown, move: Reply) => {
    const calls = api({
      "checkout/teleport": created,
      "checkout/teleport/status": status as Reply,
      "checkout/teleport/introductory-offer": move,
    });
    const trial = { eligible: false };
    const fixture = fakeSession({ trial });
    const teleporter = appTeleport(fixture.session);
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    trial.eligible = true;
    return { calls, teleporter, ...fixture };
  };

  it("starts over once both its windows are over, without asking", async () => {
    const { calls, teleporter } = await parkedThen({ status: "pending" }, { updated: true });
    await settle(TELEPORT_TTL_MS + 1_000);
    const checks = calls.filter((call) => call.path === "checkout/teleport/status").length;
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(calls.filter((call) => call.path === "checkout/teleport/status")).toHaveLength(checks);
    expect(calls.at(-1)?.path).toBe("checkout/teleport");
    teleporter.cancel();
  });

  it("starts over when the server refuses to move it to the new trial offer", async () => {
    const { calls, teleporter } = await parkedThen(
      { status: "pending" },
      new Response("no", { status: 500 }),
    );
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    expect(calls.map((call) => call.path)).toContain("checkout/teleport/introductory-offer");
    expect(calls.at(-1)?.path).toBe("checkout/teleport");
    teleporter.cancel();
  });

  it("credits a payment found while it was being moved, and starts over when it closed meanwhile", async () => {
    let move: ((value: Response) => void) | undefined;
    let status: unknown = { status: "pending" };
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (init.method === "GET") return new Response(null, { status: 204 });
        const path = new URL(url).pathname.replace(/^.*\/public\/v1\//, "");
        calls.push(path);
        if (path === "checkout/teleport/introductory-offer") {
          return new Promise<Response>((resolve) => {
            move = resolve;
          });
        }
        if (path === "checkout/teleport/status") return new Response(JSON.stringify(status));
        return new Response(JSON.stringify(created));
      }),
    );
    const trial = { eligible: false };
    const { session, events } = fakeSession({ trial });
    const teleporter = appTeleport(session);
    attach(session);
    await settle();
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    trial.eligible = true;

    const tap = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    status = { status: "completed", checkoutContextId: "ctx_mid" };
    setVisibility("visible");
    await settle();
    move?.(new Response(JSON.stringify({ updated: true })));
    await expect(tap).resolves.toBe("completed");
    expect(events().at(-1)).toBe("stripe_checkout_complete");

    status = { status: "pending" };
    void teleporter.begin({ productReference: "card", query: {} });
    await settle();
    teleporter.cancel();
    trial.eligible = false;
    const closing = teleporter.begin({ productReference: "card", query: {} });
    await settle();
    status = { status: "expired" };
    setVisibility("visible");
    await settle();
    move?.(new Response(JSON.stringify({ updated: true })));
    await settle();
    expect(calls.at(-1)).toBe("checkout/teleport");
    teleporter.cancel();
    await expect(closing).resolves.toBe("abandoned");
  });
});

const screenLink = () =>
  document.querySelector<HTMLAnchorElement>("a.sw-teleport-primary")?.getAttribute("href");

const query = (link: string | null | undefined) =>
  Object.fromEntries(new URL(String(link)).searchParams);

describe("every way the teleport page sends a buyer back to the app", () => {
  const UNIVERSAL = "https://acme.superwall.link/app-link/superwall/return";
  const SCHEME = "myapp://superwall/return";
  const direct = { route: "checkout", completion: "direct" } as const;

  it("pays with a direct completion: the universal link, then the scheme, carry the checkout", async () => {
    boot();
    api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    await teleportPage(fakeSession({ teleport: direct }).session).completePurchase("ctx_1", {
      productIdentifier: "live:price_1:14days-free",
    });
    const paid = {
      reason: "purchased",
      checkout_context_id: "ctx_1",
      product_identifier: "live:price_1:14days-free",
      should_dismiss: "true",
    };
    expect(go).toHaveBeenCalledTimes(1);
    expect(go.mock.calls[0]?.[0].startsWith(`${UNIVERSAL}?`)).toBe(true);
    expect(query(go.mock.calls[0]?.[0])).toEqual(paid);
    await settle(APP_OPEN_WAIT_MS);
    expect(go.mock.calls[1]?.[0].startsWith(`${SCHEME}?`)).toBe(true);
    expect(query(go.mock.calls[1]?.[0])).toEqual(paid);
  });

  it.each([
    ["stay", undefined, "false"],
    ["dismiss", undefined, "true"],
    [undefined, undefined, "true"],
    ["stay", "dismiss", "true"],
    ["dismiss", "stay", "false"],
  ] as const)(
    "with the paywall set to %s and the purchase to %s, says should_dismiss=%s",
    async (paywallSetting, purchaseSetting, expected) => {
      boot();
      api({ "checkout/session/complete": {} });
      const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
      await teleportPage(
        fakeSession({ teleport: direct, postPurchase: paywallSetting }).session,
      ).completePurchase("ctx_1", {
        productIdentifier: "pro",
        ...(purchaseSetting === undefined ? {} : { postPurchase: purchaseSetting }),
      });
      expect(query(go.mock.calls[0]?.[0]).should_dismiss).toBe(expected);
    },
  );

  it("pays with the success screen: nothing opens by itself, and its button carries the checkout", async () => {
    boot();
    api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    await teleportPage(fakeSession().session).completePurchase("ctx_2", {
      productIdentifier: "pro_year",
    });
    expect(go).not.toHaveBeenCalled();
    expect(query(screenLink())).toEqual({
      reason: "purchased",
      checkout_context_id: "ctx_2",
      product_identifier: "pro_year",
      should_dismiss: "true",
    });
  });

  it("pays on a page that only knows the app's scheme", async () => {
    boot({ appLinkUrl: undefined });
    api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    await teleportPage(fakeSession({ teleport: direct }).session).completePurchase("ctx_3", {
      productIdentifier: "pro",
    });
    expect(go).toHaveBeenCalledExactlyOnceWith(
      `${SCHEME}?reason=purchased&checkout_context_id=ctx_3&product_identifier=pro&should_dismiss=true`,
    );
  });

  it("leaves the product off when the page doesn't know it", async () => {
    boot();
    api({ "checkout/session/complete": {} });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    await teleportPage(fakeSession({ teleport: direct }).session).completePurchase("ctx_4", {
      productIdentifier: "",
    });
    expect(query(go.mock.calls[0]?.[0])).toEqual({
      reason: "purchased",
      checkout_context_id: "ctx_4",
      should_dismiss: "true",
    });
  });

  it("still names the checkout when the backend never hears the page complete it", async () => {
    boot();
    api({ "checkout/session/complete": new Error("offline") });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const done = teleportPage(fakeSession({ teleport: direct }).session).completePurchase("ctx_5");
    await settle(10_000);
    await done;
    expect(query(go.mock.calls[0]?.[0])).toMatchObject({
      reason: "purchased",
      checkout_context_id: "ctx_5",
    });
  });

  it("reloaded after paying, names the checkout the teleport's status reports", async () => {
    boot();
    api({
      "checkout/teleport/status": {
        status: "completed",
        checkoutContextId: "ctx_6",
        checkoutProductIdentifier: "pro_year",
      },
    });
    const teleporter = teleportPage(fakeSession({ postPurchase: "stay" }).session);
    await expect(teleporter.checkSettled(true)).resolves.toBe(true);
    expect(query(screenLink())).toEqual({
      reason: "purchased",
      checkout_context_id: "ctx_6",
      product_identifier: "pro_year",
      should_dismiss: "false",
    });
  });

  it("reloaded after a custom store purchase, names no checkout for the SDK to redeem as Stripe's", async () => {
    boot();
    api({
      "checkout/teleport/status": {
        status: "completed",
        checkoutContextId: "ctx_7",
        checkoutProductIdentifier: "custom|acme_monthly",
        customTransactionId: "txn_7",
      },
    });
    const teleporter = teleportPage(fakeSession().session);
    await expect(teleporter.checkSettled(true)).resolves.toBe(true);
    expect(query(screenLink())).toEqual({
      reason: "purchased",
      product_identifier: "custom|acme_monthly",
      should_dismiss: "true",
    });
  });

  it("leaves a custom store purchase to the page's open checkout, until it lets go", async () => {
    boot();
    api({
      "checkout/teleport/status": {
        status: "completed",
        checkoutContextId: "ctx_8",
        checkoutProductIdentifier: "custom|acme_monthly",
        customTransactionId: "txn_8",
      },
    });
    const teleporter = teleportPage(fakeSession().session);

    teleporter.holdForCustomCheckout(true);
    await expect(teleporter.checkSettled()).resolves.toBe(false);
    expect(teleporter.getStatus().status).not.toBe("completed");
    expect(document.querySelector(".sw-teleport[role=status]")).toBeNull();

    teleporter.holdForCustomCheckout(false);
    await expect(teleporter.checkSettled()).resolves.toBe(true);
    expect(teleporter.getStatus()).toMatchObject({ status: "completed", paidElsewhere: true });
  });

  it.each([
    ["dismiss", "stay", "false"],
    ["stay", "dismiss", "true"],
  ] as const)(
    "reloaded after a paywall set to %s was bought with %s, still says should_dismiss=%s",
    async (paywallSetting, purchaseSetting, expected) => {
      boot();
      api({ "checkout/session/complete": {} });
      await teleportPage(fakeSession({ postPurchase: paywallSetting }).session).completePurchase(
        "ctx_8",
        { productIdentifier: "pro", postPurchase: purchaseSetting },
      );
      document.body.replaceChildren();
      boot();
      api({
        "checkout/teleport/status": {
          status: "completed",
          checkoutContextId: "ctx_8",
          checkoutProductIdentifier: "pro",
        },
      });
      const reloaded = teleportPage(fakeSession({ postPurchase: paywallSetting }).session);
      await expect(reloaded.checkSettled(true)).resolves.toBe(true);
      expect(query(screenLink()).should_dismiss).toBe(expected);
    },
  );

  it("reloaded where storage throws, falls back to the paywall's setting", async () => {
    boot();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    api({ "checkout/teleport/status": { status: "completed", checkoutContextId: "ctx_9" } });
    const teleporter = teleportPage(fakeSession({ postPurchase: "stay" }).session);
    await teleporter.checkSettled(true);
    expect(query(screenLink()).should_dismiss).toBe("false");
  });

  it("paying where storage refuses the save still goes back with the purchase's dismissal", async () => {
    boot();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    api({ "checkout/session/complete": {} });
    await teleportPage(fakeSession({ postPurchase: "dismiss" }).session).completePurchase(
      "ctx_10",
      {
        productIdentifier: "pro",
        postPurchase: "stay",
      },
    );
    expect(query(screenLink())).toEqual({
      reason: "purchased",
      checkout_context_id: "ctx_10",
      product_identifier: "pro",
      should_dismiss: "false",
    });
  });

  it("paid in another tab, a tap on a direct page goes back with that checkout", async () => {
    boot({ shared: true });
    api({ "checkout/teleport/status": { status: "completed", checkoutContextId: "ctx_7" } });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const teleporter = teleportPage(fakeSession({ teleport: direct }).session);
    await expect(teleporter.checkSettled()).resolves.toBe(true);
    go.mockClear();
    await expect(teleporter.whenUnsettled()).resolves.toBe(false);
    expect(query(go.mock.calls[0]?.[0])).toEqual({
      reason: "purchased",
      checkout_context_id: "ctx_7",
      should_dismiss: "true",
    });
  });

  it("paid, with a status that names no checkout, goes back with the reason alone", async () => {
    boot();
    api({ "checkout/teleport/status": { status: "completed" } });
    const teleporter = teleportPage(fakeSession().session);
    await teleporter.checkSettled(true);
    expect(screenLink()).toBe(`${UNIVERSAL}?reason=purchased`);
  });

  it.each(["closed", "failed"] as const)("goes back %s without any checkout", async (reason) => {
    boot();
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    void teleportPage(fakeSession().session).returnToApp(reason);
    expect(go).toHaveBeenCalledExactlyOnceWith(`${UNIVERSAL}?reason=${reason}`);
  });

  it("never pays: a status that stays pending adds nothing to a later return", async () => {
    boot();
    api({ "checkout/teleport/status": { status: "pending" } });
    const go = vi.spyOn(pageNavigation, "assign").mockImplementation(() => undefined);
    const teleporter = teleportPage(fakeSession().session);
    await expect(teleporter.checkSettled(true)).resolves.toBe(false);
    void teleporter.returnToApp("closed");
    expect(go).toHaveBeenCalledExactlyOnceWith(`${UNIVERSAL}?reason=closed`);
  });
});
