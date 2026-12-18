import { act, fireEvent, renderHook } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuperwallProvider } from "../../src";
import { usePurchase } from "../../src/hooks";
import { purchaseEventsFor, joinAttempt, type PurchaseAttempt } from "../../src/checkout/events";
import {
  captureOrigin,
  checkoutOfMode,
  branchAttempt,
  cancelOrigin,
  CLICK_WINDOW_MS,
  markAbandon,
  currentRoute,
  recordRoute,
  resolveOrigin,
  stampOrigin,
  trackPurchaseOrigins,
} from "../../src/checkout/origin";
import type { TOutgoingMessage } from "@superwall/runtime";
import { createHost, flush, testConfig, type HostProps } from "../helpers";

let now = 1_000_000_000;
const advance = (ms: number) => {
  now += ms;
};

beforeEach(() => {
  now += 60 * 60 * 1000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const placementsOf = (calls: { kind: string }[]) =>
  calls.flatMap((call) =>
    call.kind === "customPlacement"
      ? [call as { kind: "customPlacement"; name: string; params: Record<string, unknown> }]
      : [],
  );

const renderPurchase = (host: HostProps = {}) => {
  const outgoing: TOutgoingMessage[] = [];
  const { transport, delegate } = createHost({
    ...host,
    onOutgoing: (message) => outgoing.push(message),
  });
  const wrapper = ({ children }: React.PropsWithChildren) => (
    <SuperwallProvider config={testConfig} transport={transport}>
      {children}
    </SuperwallProvider>
  );
  const rendered = renderHook(() => usePurchase(), { wrapper });
  return { ...rendered, outgoing, placements: () => placementsOf(delegate.calls) };
};

const click = (html: string, selector: string) => {
  document.body.innerHTML = html;
  const target = document.querySelector(selector);
  if (!target) throw new Error(`no ${selector}`);
  fireEvent.click(target);
};

const buy = async (result: { current: ReturnType<typeof usePurchase> }, reference = "primary") => {
  await act(async () => {
    await result.current.purchase(reference);
  });
};

describe("purchase origin placements", () => {
  it("posts start and complete with the route as the origin when nothing was clicked", async () => {
    const { result, placements } = renderPurchase();
    await flush();
    await buy(result);

    expect(placements()).toEqual([
      {
        kind: "customPlacement",
        name: "sw_purchase_start",
        params: {
          origin: "paywall",
          origin_source: "route",
          product_id: "pro_3999_year",
          route: "paywall",
          checkout: "store",
        },
      },
      {
        kind: "customPlacement",
        name: "sw_purchase_complete",
        params: {
          origin: "paywall",
          origin_source: "route",
          product_id: "pro_3999_year",
          route: "paywall",
          checkout: "store",
        },
      },
    ]);
  });

  it("names a purchase() call's origin over anything clicked, and keeps it off the SDK's purchase", async () => {
    const { result, placements, outgoing } = renderPurchase();
    await flush();
    click('<div data-origin="banner"><button id="b">Go</button></div>', "#b");
    await act(async () => {
      await result.current.purchase("primary", { origin: " hero_cta " });
    });

    expect(placements().map((placement) => placement.params)).toEqual([
      expect.objectContaining({ origin: "hero_cta", origin_source: "explicit" }),
      expect.objectContaining({ origin: "hero_cta", origin_source: "explicit" }),
    ]);
    const purchase = outgoing.find((message) => message.event_name === "purchase");
    expect(purchase).toBeDefined();
    expect(JSON.stringify(purchase)).not.toContain("hero_cta");
  });

  it("resolves the origin when purchase() is called, not when the store answers", async () => {
    let answer: ((outcome: "completed") => void) | undefined;
    const { result, placements } = renderPurchase({
      purchase: () => new Promise((resolve) => (answer = resolve)),
    });
    await flush();
    click("<button id='b'>Subscribe</button>", "#b");
    let pending: Promise<unknown> | undefined;
    act(() => {
      pending = result.current.purchase("primary");
    });
    advance(CLICK_WINDOW_MS * 5);
    await act(async () => {
      answer?.("completed");
      await pending;
    });

    expect(placements().map((placement) => placement.params.origin)).toEqual([
      "Subscribe",
      "Subscribe",
    ]);
  });

  it("names the clicked element's nearest data-origin", async () => {
    const { result, placements } = renderPurchase();
    await flush();
    click('<div data-origin="hero_cta"><button><span id="t">Go</span></button></div>', "#t");
    await buy(result);

    expect(placements()[0]?.params).toMatchObject({
      origin: "hero_cta",
      origin_source: "data_attribute",
    });
  });

  it("falls back to the clicked button's text, whitespace collapsed", async () => {
    const { result, placements } = renderPurchase();
    await flush();
    click("<button id='b'>  Start\n  free trial </button>", "#b");
    await buy(result);

    expect(placements()[0]?.params).toMatchObject({
      origin: "Start free trial",
      origin_source: "button_text",
    });
  });

  it("ignores a click older than the click window", async () => {
    const { result, placements } = renderPurchase();
    await flush();
    click("<button id='b'>Old</button>", "#b");
    advance(CLICK_WINDOW_MS + 1);
    await buy(result);

    expect(placements()[0]?.params).toMatchObject({ origin: "paywall", origin_source: "route" });
  });

  it("never names a purchase after an abandon <productId>_abandon", async () => {
    const { result, placements } = renderPurchase({ purchase: "abandoned" });
    await flush();
    await buy(result);
    advance(1000);
    click("<button id='b'>Claim offer</button>", "#b");
    await buy(result, "secondary");
    advance(CLICK_WINDOW_MS + 1);
    await buy(result, "secondary");

    const names = placements().map((placement) => placement.name);
    expect(names).toEqual([
      "sw_purchase_start",
      "sw_purchase_abandon",
      "sw_purchase_start",
      "sw_purchase_abandon",
      "sw_purchase_start",
      "sw_purchase_abandon",
    ]);
    expect(placements()[2]?.params).toMatchObject({
      origin: "Claim offer",
      origin_source: "button_text",
      product_id: "pro_999_month",
    });
    expect(placements()[4]?.params).toMatchObject({ origin: "paywall", origin_source: "route" });
  });

  it("reports a store failure with its reason", async () => {
    const { result, placements } = renderPurchase({ purchase: "failed" });
    await flush();
    await buy(result);

    expect(placements()[1]).toMatchObject({
      name: "sw_purchase_fail",
      params: { origin: "paywall", product_id: "pro_3999_year", reason: "unknown" },
    });
  });
});

const fakeSession = () => ({
  getSnapshot: () => ({
    productsByReference: { primary: { reference: "primary", productId: "pro_1", variables: {} } },
  }),
  customPlacement: vi.fn<(name: string, params?: Record<string, unknown>) => void>(),
  purchaseEvent: vi.fn<(name: string, params?: Record<string, unknown>) => void>(),
});

describe("trackPurchaseOrigins", () => {
  it("keeps the starting attempt's origin and checkout for a later completion", () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const attempt: PurchaseAttempt = { origin: "hero", originSource: "explicit" };
    attempt.checkout = "teleport";
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt });
    recordRoute(session, "offer");
    events.emit("complete", { referenceName: "primary", attempt });
    stop();

    expect(session.customPlacement.mock.calls).toEqual([
      [
        "sw_purchase_start",
        {
          origin: "hero",
          origin_source: "explicit",
          product_id: "pro_1",
          route: "paywall",
          checkout: "teleport",
        },
      ],
      [
        "sw_purchase_complete",
        {
          origin: "hero",
          origin_source: "explicit",
          product_id: "pro_1",
          route: "offer",
          checkout: "teleport",
        },
      ],
    ]);
  });

  it("reports a joined attempt's completion once, with the lead's origin", () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const lead: PurchaseAttempt = { origin: "first", originSource: "explicit" };
    const joiner: PurchaseAttempt = { origin: "second", originSource: "explicit" };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: lead });
    joinAttempt(lead, joiner);
    events.emit("start", { referenceName: "primary", attempt: joiner });
    events.emit("complete", { referenceName: "primary", attempt: lead });
    events.emit("complete", { referenceName: "primary", attempt: joiner });
    events.emit("abandon", { referenceName: "primary", attempt: joiner });
    stop();

    expect(
      session.customPlacement.mock.calls.map(([name, params]) => [name, params?.origin]),
    ).toEqual([
      ["sw_purchase_start", "first"],
      ["sw_purchase_complete", "first"],
    ]);
  });

  it("starts a teleport once when a second call joins it right after its own start", async () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const lead: PurchaseAttempt = { origin: "first", originSource: "explicit" };
    const joiner: PurchaseAttempt = { origin: "second", originSource: "explicit" };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: lead });
    await Promise.resolve();
    events.emit("start", { referenceName: "primary", attempt: joiner });
    joinAttempt(lead, joiner);
    await Promise.resolve();
    events.emit("complete", { referenceName: "primary", attempt: joiner });
    stop();

    expect(
      session.customPlacement.mock.calls.map(([name, params]) => [name, params?.origin]),
    ).toEqual([
      ["sw_purchase_start", "first"],
      ["sw_purchase_complete", "first"],
    ]);
  });

  const placementsWith = (session: ReturnType<typeof fakeSession>, ...keys: string[]) =>
    session.customPlacement.mock.calls.map(([name, params]) => [
      name,
      ...keys.map((key) => params?.[key]),
    ]);

  it("ends the teleport and starts a hand-off of its own, opened by the teleport's button", async () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const teleport: PurchaseAttempt = {
      origin: "hero",
      originSource: "data_attribute",
      checkout: "teleport",
    };
    const handed: PurchaseAttempt = { origin: "Monthly", originSource: "button_text" };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: teleport });
    await Promise.resolve();
    branchAttempt(teleport, handed, "teleport_hand_off", "handed_off");
    events.emit("start", { referenceName: "primary", attempt: handed });
    joinAttempt(teleport, handed);
    await Promise.resolve();
    events.emit("complete", { referenceName: "primary", attempt: handed });
    stop();

    expect(placementsWith(session, "origin", "checkout", "opened_by", "abandon_reason")).toEqual([
      ["sw_purchase_start", "hero", "teleport", undefined, undefined],
      ["sw_purchase_abandon", "hero", "teleport", undefined, "handed_off"],
      ["sw_purchase_start", "Monthly", "teleport_hand_off", "hero", undefined],
      ["sw_purchase_complete", "Monthly", "teleport_hand_off", "hero", undefined],
    ]);
  });

  it("closes the teleport only once, and not at all if it already ended", async () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const teleport: PurchaseAttempt = { origin: "hero", checkout: "teleport" };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: teleport });
    events.emit("abandon", { referenceName: "primary", attempt: teleport });
    const late: PurchaseAttempt = { origin: "sw_teleport_pay_in_app", originSource: "framework" };
    branchAttempt(teleport, late, "teleport_in_app_fallback", "paid_in_app");
    events.emit("start", { referenceName: "primary", attempt: late });
    await Promise.resolve();
    stop();

    expect(placementsWith(session, "origin")).toEqual([
      ["sw_purchase_start", "hero"],
      ["sw_purchase_abandon", "hero"],
      ["sw_purchase_start", "sw_teleport_pay_in_app"],
    ]);
  });

  it("leaves a branch with no teleport attempt as its own purchase, opened by nothing", () => {
    const handed: PurchaseAttempt = { origin: "Monthly", originSource: "button_text" };
    branchAttempt(undefined, handed, "teleport_hand_off", "handed_off");
    expect(handed).toEqual({
      origin: "Monthly",
      originSource: "button_text",
      checkout: "teleport_hand_off",
      separate: true,
    });
  });

  it("reports the waiting screen's Cancel under its own origin with the reason", () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const teleport: PurchaseAttempt = { origin: "hero", originSource: "data_attribute" };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: teleport });
    cancelOrigin(teleport);
    events.emit("abandon", { referenceName: "primary", attempt: teleport });
    stop();

    expect(
      placementsWith(session, "origin", "origin_source", "opened_by", "abandon_reason"),
    ).toEqual([
      ["sw_purchase_start", "hero", "data_attribute", undefined, undefined],
      ["sw_purchase_abandon", "sw_teleport_cancel", "framework", "hero", "cancel"],
    ]);
  });

  it("keeps the first abandon reason and ignores a missing attempt", () => {
    const attempt: PurchaseAttempt = {};
    markAbandon(undefined, "expired");
    cancelOrigin(undefined);
    markAbandon(attempt, "returned_unpaid");
    markAbandon(attempt, "expired");
    expect(attempt).toEqual({ abandonReason: "returned_unpaid" });
  });

  it("reports each distinct failure, then the completion that follows it", () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const attempt: PurchaseAttempt = {};
    const declined = { reason: "unknown" as const };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt });
    events.emit("failure", { referenceName: "primary", attempt, failure: declined });
    events.emit("failure", { referenceName: "primary", attempt, failure: declined });
    events.emit("failure", {
      referenceName: "primary",
      attempt,
      failure: { reason: "superseded" },
    });
    events.emit("complete", { referenceName: "primary", attempt });
    events.emit("failure", {
      referenceName: "primary",
      attempt,
      failure: { reason: "superseded" },
    });
    stop();

    expect(
      session.customPlacement.mock.calls.map(([name, params]) => [name, params?.reason]),
    ).toEqual([
      ["sw_purchase_start", undefined],
      ["sw_purchase_fail", "unknown"],
      ["sw_purchase_fail", "superseded"],
      ["sw_purchase_complete", undefined],
    ]);
  });

  it("pairs events without an attempt by product reference", () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const events = purchaseEventsFor(session);
    click('<button id="b" data-origin="store_cta">Buy</button>', "#b");
    events.emit("start", { referenceName: "primary" });
    advance(CLICK_WINDOW_MS + 1);
    recordRoute(session, "after");
    events.emit("complete", { referenceName: "primary" });
    events.emit("start", { referenceName: "primary" });
    stop();

    expect(
      session.customPlacement.mock.calls.map(([name, params]) => [name, params?.origin]),
    ).toEqual([
      ["sw_purchase_start", "store_cta"],
      ["sw_purchase_complete", "store_cta"],
      ["sw_purchase_start", "after"],
    ]);
  });

  it("falls back to the reference when the product is unknown", () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    purchaseEventsFor(session).emit("start", { referenceName: "ghost", attempt: {} });
    stop();

    expect(session.customPlacement.mock.calls[0]?.[1]).toMatchObject({ product_id: "ghost" });
  });

  it("stops posting once unsubscribed", () => {
    const session = fakeSession();
    trackPurchaseOrigins(session)();
    purchaseEventsFor(session).emit("start", { referenceName: "primary", attempt: {} });

    expect(session.customPlacement).not.toHaveBeenCalled();
  });
});

describe("sw_purchase_* params contract", () => {
  const base = { product_id: "pro_1", route: "paywall" };

  it("sends exactly these keys on a plain purchase and its failure", () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const attempt: PurchaseAttempt = {
      origin: "hero",
      originSource: "explicit",
      checkout: "sheet",
    };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt });
    events.emit("failure", {
      referenceName: "primary",
      attempt,
      failure: { reason: "card_declined", store: "stripe", code: "card_declined" },
    });
    events.emit("complete", { referenceName: "primary", attempt });
    stop();

    expect(session.customPlacement.mock.calls).toStrictEqual([
      [
        "sw_purchase_start",
        { ...base, origin: "hero", origin_source: "explicit", checkout: "sheet" },
      ],
      [
        "sw_purchase_fail",
        {
          ...base,
          origin: "hero",
          origin_source: "explicit",
          checkout: "sheet",
          reason: "card_declined",
        },
      ],
      [
        "sw_purchase_complete",
        { ...base, origin: "hero", origin_source: "explicit", checkout: "sheet" },
      ],
    ]);
  });

  it("sends the waiting screen's Cancel with origin, opened_by and abandon_reason", () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const teleport: PurchaseAttempt = {
      origin: "hero",
      originSource: "data_attribute",
      checkout: "teleport",
    };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: teleport });
    cancelOrigin(teleport);
    events.emit("abandon", { referenceName: "primary", attempt: teleport });
    stop();

    expect(session.customPlacement.mock.calls).toStrictEqual([
      [
        "sw_purchase_start",
        { ...base, origin: "hero", origin_source: "data_attribute", checkout: "teleport" },
      ],
      [
        "sw_purchase_abandon",
        {
          ...base,
          origin: "sw_teleport_cancel",
          origin_source: "framework",
          checkout: "teleport",
          opened_by: "hero",
          abandon_reason: "cancel",
        },
      ],
    ]);
  });

  it("sends Pay in app as its own purchase after closing the teleport", async () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    const teleport: PurchaseAttempt = {
      origin: "hero",
      originSource: "explicit",
      checkout: "teleport",
    };
    const inApp: PurchaseAttempt = { origin: "sw_teleport_pay_in_app", originSource: "framework" };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: teleport });
    await Promise.resolve();
    branchAttempt(teleport, inApp, "teleport_in_app_fallback", "paid_in_app");
    events.emit("start", { referenceName: "primary", attempt: inApp });
    await Promise.resolve();
    events.emit("abandon", { referenceName: "primary", attempt: inApp });
    stop();

    const inAppParams = {
      ...base,
      origin: "sw_teleport_pay_in_app",
      origin_source: "framework",
      checkout: "teleport_in_app_fallback",
      opened_by: "hero",
    };
    expect(session.customPlacement.mock.calls).toStrictEqual([
      [
        "sw_purchase_start",
        { ...base, origin: "hero", origin_source: "explicit", checkout: "teleport" },
      ],
      [
        "sw_purchase_abandon",
        {
          ...base,
          origin: "hero",
          origin_source: "explicit",
          checkout: "teleport",
          abandon_reason: "paid_in_app",
        },
      ],
      ["sw_purchase_start", inAppParams],
      ["sw_purchase_abandon", inAppParams],
    ]);
  });

  it.each(["returned_unpaid", "expired", "replaced", "offer_changed", "handed_off"] as const)(
    "sends abandon_reason %s on a teleport abandon, with the opening origin",
    (reason) => {
      const session = fakeSession();
      const stop = trackPurchaseOrigins(session);
      const teleport: PurchaseAttempt = {
        origin: "Subscribe",
        originSource: "button_text",
        checkout: "teleport",
      };
      const events = purchaseEventsFor(session);
      events.emit("start", { referenceName: "primary", attempt: teleport });
      markAbandon(teleport, reason);
      events.emit("abandon", { referenceName: "primary", attempt: teleport });
      stop();

      expect(session.customPlacement.mock.calls[1]).toStrictEqual([
        "sw_purchase_abandon",
        {
          ...base,
          origin: "Subscribe",
          origin_source: "button_text",
          checkout: "teleport",
          abandon_reason: reason,
        },
      ]);
    },
  );
});

describe("captureOrigin", () => {
  it("keeps the button's text from when it was captured", () => {
    click('<button id="b">Start trial</button>', "#b");
    const origin = captureOrigin({});
    document.querySelector("#b")!.textContent = "Processing…";
    expect(origin()).toEqual({ origin: "Start trial", originSource: "button_text" });
  });

  it("ignores a click made after capture when there was none before", () => {
    const session = {};
    recordRoute(session, "plans");
    const origin = captureOrigin(session);
    click('<button id="b" data-origin="later">Later</button>', "#b");
    expect(origin()).toEqual({ origin: "plans", originSource: "route" });
  });
});

describe("checkoutOfMode", () => {
  it("names the wallet, the hosted page and the sheet", () => {
    expect(checkoutOfMode("applePay")).toBe("apple_pay");
    expect(checkoutOfMode("external")).toBe("hosted");
    expect(checkoutOfMode("sheet")).toBe("sheet");
    expect(checkoutOfMode("elements")).toBe("sheet");
  });
});

describe("resolveOrigin", () => {
  it("prefers a trimmed explicit origin", () => {
    expect(resolveOrigin({}, "  hero ")).toEqual({ origin: "hero", originSource: "explicit" });
  });

  it("ignores a blank explicit origin", () => {
    expect(resolveOrigin({}, "  ")).toEqual({ origin: "paywall", originSource: "route" });
  });

  it("reads an aria-label when the button has no text", () => {
    click('<button id="b" aria-label="Subscribe"><svg></svg></button>', "#b");
    expect(resolveOrigin({})).toEqual({ origin: "Subscribe", originSource: "button_text" });
  });

  it("falls to the route for a button with no text and no label", () => {
    click('<button id="b"><svg></svg></button>', "#b");
    expect(resolveOrigin({})).toEqual({ origin: "paywall", originSource: "route" });
  });

  it("ignores a click whose target is not an element", () => {
    fireEvent.click(document);
    expect(resolveOrigin({})).toEqual({ origin: "paywall", originSource: "route" });
  });

  it("reads an input button's value and caps the text", () => {
    click(`<input id="b" type="submit" value="${"x".repeat(80)}" />`, "#b");
    expect(resolveOrigin({}).origin).toHaveLength(64);
  });

  it("falls to the route when the click hit no button", () => {
    const session = {};
    recordRoute(session, "plans");
    click("<p id='p'>text</p>", "#p");
    expect(resolveOrigin(session)).toEqual({ origin: "plans", originSource: "route" });
    expect(currentRoute({})).toBe("paywall");
  });

  it("stamps an explicit origin onto the attempt", () => {
    const plain: PurchaseAttempt = {};
    stampOrigin({}, plain, "hero");
    expect(plain).toEqual({ origin: "hero", originSource: "explicit" });
  });
});

type HostWindow = typeof window & {
  webPaywallCtrl?: { props?: { clientSurface?: unknown } };
  __SW_TELEPORT__?: unknown;
};

const hosts = {
  "web-paywall": () => {
    (window as HostWindow).webPaywallCtrl = { props: { clientSurface: "web-direct" } };
  },
  "web-teleport": () => {
    (window as HostWindow).__SW_TELEPORT__ = { id: "tp_1", route: "paywall" };
  },
  "web-sdk": () => {
    (window as HostWindow).webPaywallCtrl = { props: { clientSurface: "web-sdk" } };
  },
};

const runAll = async (session: ReturnType<typeof fakeSession>) => {
  const stop = trackPurchaseOrigins(session);
  const events = purchaseEventsFor(session);
  const first: PurchaseAttempt = { origin: "hero", originSource: "explicit", checkout: "sheet" };
  const second: PurchaseAttempt = {};
  events.emit("start", { referenceName: "primary", attempt: first });
  await Promise.resolve();
  events.emit("failure", {
    referenceName: "primary",
    attempt: first,
    failure: { reason: "unknown" },
  });
  events.emit("complete", { referenceName: "primary", attempt: first });
  events.emit("start", { referenceName: "primary", attempt: second });
  events.emit("abandon", { referenceName: "primary", attempt: second });
  stop();
  return {
    placements: session.customPlacement.mock.calls,
    events: session.purchaseEvent.mock.calls,
  };
};

const EVERY_EVENT = [
  "sw_purchase_start",
  "sw_purchase_fail",
  "sw_purchase_complete",
  "sw_purchase_start",
  "sw_purchase_abandon",
];

describe("purchase origins by host", () => {
  afterEach(() => {
    delete (window as HostWindow).webPaywallCtrl;
    delete (window as HostWindow).__SW_TELEPORT__;
  });

  it.each(["web-paywall", "web-teleport", "web-sdk"] as const)(
    "sends every sw_purchase_* as a purchase event on %s, never as a placement",
    async (host) => {
      hosts[host]();
      const sent = await runAll(fakeSession());
      expect(sent.placements).toEqual([]);
      expect(sent.events.map(([name]) => name)).toEqual(EVERY_EVENT);
      expect(sent.events[0]?.[1]).toStrictEqual({
        origin: "hero",
        origin_source: "explicit",
        product_id: "pro_1",
        route: "paywall",
        checkout: "sheet",
      });
      expect(sent.events[1]?.[1]).toMatchObject({ reason: "unknown", origin: "hero" });
    },
  );

  it("keeps sw_purchase_* as placements everywhere else", async () => {
    const sent = await runAll(fakeSession());
    expect(sent.events).toEqual([]);
    expect(sent.placements.map(([name]) => name)).toEqual(EVERY_EVENT);
  });

  it("reads the host at each post, not when tracking starts", async () => {
    const session = fakeSession();
    const stop = trackPurchaseOrigins(session);
    hosts["web-paywall"]();
    purchaseEventsFor(session).emit("start", { referenceName: "primary", attempt: {} });
    await Promise.resolve();
    stop();
    expect(session.purchaseEvent.mock.calls.map(([name]) => name)).toEqual(["sw_purchase_start"]);
    expect(session.customPlacement).not.toHaveBeenCalled();
  });

  it("completes a purchase on a hosted web paywall, posting purchase events and no placement", async () => {
    hosts["web-paywall"]();
    const { result, placements, outgoing } = renderPurchase();
    await flush();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.purchase("primary");
    });

    expect(placements()).toEqual([]);
    expect(outgoing.some((message) => message.event_name === "custom_placement")).toBe(false);
    expect(
      outgoing.flatMap((message) =>
        message.event_name === "purchase_event" ? [message.name] : [],
      ),
    ).toEqual(["sw_purchase_start", "sw_purchase_complete"]);
    expect(outgoing.some((message) => message.event_name === "purchase")).toBe(true);
    expect(outcome).toMatchObject({ status: "completed" });
  });
});
