import { act, fireEvent, renderHook } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuperwallProvider } from "../../src";
import { usePurchase } from "../../src/hooks";
import { purchaseEventsFor, joinAttempt, type PurchaseAttempt } from "../../src/checkout/events";
import {
  ABANDON_WINDOW_MS,
  captureSurface,
  checkoutOfMode,
  CLICK_WINDOW_MS,
  continueAttempt,
  currentRoute,
  recordRoute,
  resolveSurface,
  stampSurface,
  trackPurchaseSurfaces,
} from "../../src/checkout/surface";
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

describe("purchase surface placements", () => {
  it("posts start and complete with the route as the surface when nothing was clicked", async () => {
    const { result, placements } = renderPurchase();
    await flush();
    await buy(result);

    expect(placements()).toEqual([
      {
        kind: "customPlacement",
        name: "sw_purchase_start",
        params: {
          surface: "paywall",
          surface_source: "route",
          product_id: "pro_3999_year",
          route: "paywall",
          checkout: "store",
        },
      },
      {
        kind: "customPlacement",
        name: "sw_purchase_complete",
        params: {
          surface: "paywall",
          surface_source: "route",
          product_id: "pro_3999_year",
          route: "paywall",
          checkout: "store",
        },
      },
    ]);
  });

  it("names a purchase() call's surface over anything clicked, and keeps it off the SDK's purchase", async () => {
    const { result, placements, outgoing } = renderPurchase();
    await flush();
    click('<div data-surface="banner"><button id="b">Go</button></div>', "#b");
    await act(async () => {
      await result.current.purchase("primary", { surface: " hero_cta " });
    });

    expect(placements().map((placement) => placement.params)).toEqual([
      expect.objectContaining({ surface: "hero_cta", surface_source: "explicit" }),
      expect.objectContaining({ surface: "hero_cta", surface_source: "explicit" }),
    ]);
    const purchase = outgoing.find((message) => message.event_name === "purchase");
    expect(purchase).toBeDefined();
    expect(JSON.stringify(purchase)).not.toContain("hero_cta");
  });

  it("resolves the surface when purchase() is called, not when the store answers", async () => {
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

    expect(placements().map((placement) => placement.params.surface)).toEqual([
      "Subscribe",
      "Subscribe",
    ]);
  });

  it("names the clicked element's nearest data-surface", async () => {
    const { result, placements } = renderPurchase();
    await flush();
    click('<div data-surface="hero_cta"><button><span id="t">Go</span></button></div>', "#t");
    await buy(result);

    expect(placements()[0]?.params).toMatchObject({
      surface: "hero_cta",
      surface_source: "data_attribute",
    });
  });

  it("falls back to the clicked button's text, whitespace collapsed", async () => {
    const { result, placements } = renderPurchase();
    await flush();
    click("<button id='b'>  Start\n  free trial </button>", "#b");
    await buy(result);

    expect(placements()[0]?.params).toMatchObject({
      surface: "Start free trial",
      surface_source: "button_text",
    });
  });

  it("ignores a click older than the click window", async () => {
    const { result, placements } = renderPurchase();
    await flush();
    click("<button id='b'>Old</button>", "#b");
    advance(CLICK_WINDOW_MS + 1);
    await buy(result);

    expect(placements()[0]?.params).toMatchObject({ surface: "paywall", surface_source: "route" });
  });

  it("names a purchase right after an abandon <productId>_abandon, once", async () => {
    const { result, placements } = renderPurchase({ purchase: "abandoned" });
    await flush();
    await buy(result);
    advance(1000);
    click("<button id='b'>Claim offer</button>", "#b");
    await buy(result, "secondary");
    advance(1000);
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
      surface: "pro_3999_year_abandon",
      surface_source: "abandon_follow_up",
      product_id: "pro_999_month",
    });
    expect(placements()[4]?.params).toMatchObject({
      surface: "pro_999_month_abandon",
      surface_source: "abandon_follow_up",
    });
  });

  it("lets a data-surface win over the abandon follow-up", async () => {
    const { result, placements } = renderPurchase({ purchase: "abandoned" });
    await flush();
    await buy(result);
    click('<button id="b" data-surface="offer_sheet">Claim</button>', "#b");
    await buy(result);

    expect(placements()[2]?.params).toMatchObject({
      surface: "offer_sheet",
      surface_source: "data_attribute",
    });
  });

  it("drops the abandon follow-up after its window", async () => {
    const { result, placements } = renderPurchase({ purchase: "abandoned" });
    await flush();
    await buy(result);
    advance(ABANDON_WINDOW_MS + 1);
    await buy(result);

    expect(placements()[2]?.params).toMatchObject({ surface: "paywall", surface_source: "route" });
  });

  it("reports a store failure with its reason", async () => {
    const { result, placements } = renderPurchase({ purchase: "failed" });
    await flush();
    await buy(result);

    expect(placements()[1]).toMatchObject({
      name: "sw_purchase_fail",
      params: { surface: "paywall", product_id: "pro_3999_year", reason: "unknown" },
    });
  });
});

const fakeSession = () => ({
  getSnapshot: () => ({
    productsByReference: { primary: { reference: "primary", productId: "pro_1", variables: {} } },
  }),
  customPlacement: vi.fn<(name: string, params?: Record<string, unknown>) => void>(),
});

describe("trackPurchaseSurfaces", () => {
  it("keeps the starting attempt's surface and checkout for a later completion", () => {
    const session = fakeSession();
    const stop = trackPurchaseSurfaces(session);
    const attempt: PurchaseAttempt = { surface: "hero", surfaceSource: "explicit" };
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
          surface: "hero",
          surface_source: "explicit",
          product_id: "pro_1",
          route: "paywall",
          checkout: "teleport",
        },
      ],
      [
        "sw_purchase_complete",
        {
          surface: "hero",
          surface_source: "explicit",
          product_id: "pro_1",
          route: "offer",
          checkout: "teleport",
        },
      ],
    ]);
  });

  it("reports a joined attempt's completion once, with the lead's surface", () => {
    const session = fakeSession();
    const stop = trackPurchaseSurfaces(session);
    const lead: PurchaseAttempt = { surface: "first", surfaceSource: "explicit" };
    const joiner: PurchaseAttempt = { surface: "second", surfaceSource: "explicit" };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: lead });
    joinAttempt(lead, joiner);
    events.emit("start", { referenceName: "primary", attempt: joiner });
    events.emit("complete", { referenceName: "primary", attempt: lead });
    events.emit("complete", { referenceName: "primary", attempt: joiner });
    events.emit("abandon", { referenceName: "primary", attempt: joiner });
    stop();

    expect(
      session.customPlacement.mock.calls.map(([name, params]) => [name, params?.surface]),
    ).toEqual([
      ["sw_purchase_start", "first"],
      ["sw_purchase_complete", "first"],
    ]);
  });

  it("starts a teleport once when a second call joins it right after its own start", async () => {
    const session = fakeSession();
    const stop = trackPurchaseSurfaces(session);
    const lead: PurchaseAttempt = { surface: "first", surfaceSource: "explicit" };
    const joiner: PurchaseAttempt = { surface: "second", surfaceSource: "explicit" };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: lead });
    await Promise.resolve();
    events.emit("start", { referenceName: "primary", attempt: joiner });
    joinAttempt(lead, joiner);
    await Promise.resolve();
    events.emit("complete", { referenceName: "primary", attempt: joiner });
    stop();

    expect(
      session.customPlacement.mock.calls.map(([name, params]) => [name, params?.surface]),
    ).toEqual([
      ["sw_purchase_start", "first"],
      ["sw_purchase_complete", "first"],
    ]);
  });

  it("reports a hand-off under the tapped button's surface, starting nothing new", () => {
    const session = fakeSession();
    const stop = trackPurchaseSurfaces(session);
    const teleport: PurchaseAttempt = {
      surface: "hero",
      surfaceSource: "data_attribute",
      checkout: "teleport",
    };
    const handed: PurchaseAttempt = { surface: "Monthly", surfaceSource: "button_text" };
    const events = purchaseEventsFor(session);
    events.emit("start", { referenceName: "primary", attempt: teleport });
    continueAttempt(teleport, handed, "teleport_hand_off");
    events.emit("start", { referenceName: "primary", attempt: handed });
    joinAttempt(teleport, handed);
    events.emit("complete", { referenceName: "primary", attempt: handed });
    stop();

    expect(teleport).toMatchObject({
      surface: "Monthly",
      surfaceSource: "button_text",
      checkout: "teleport_hand_off",
    });
    expect(
      session.customPlacement.mock.calls.map(([name, params]) => [
        name,
        params?.surface,
        params?.checkout,
      ]),
    ).toEqual([
      ["sw_purchase_start", "hero", "teleport"],
      ["sw_purchase_complete", "Monthly", "teleport_hand_off"],
    ]);
  });

  it("gives a hand-off with no surface of its own the teleport's", () => {
    const teleport: PurchaseAttempt = { surface: "hero", surfaceSource: "data_attribute" };
    const handed: PurchaseAttempt = {};
    continueAttempt(teleport, handed, "teleport_hand_off");
    expect(handed).toEqual({
      surface: "hero",
      surfaceSource: "data_attribute",
      checkout: "teleport_hand_off",
    });
  });

  it("leaves a hand-off with no teleport attempt as its own purchase", () => {
    const handed: PurchaseAttempt = { surface: "Monthly", surfaceSource: "button_text" };
    continueAttempt(undefined, handed, "teleport_hand_off");
    expect(handed).toEqual({ surface: "Monthly", surfaceSource: "button_text" });
  });

  it("reports each distinct failure, then the completion that follows it", () => {
    const session = fakeSession();
    const stop = trackPurchaseSurfaces(session);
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
    const stop = trackPurchaseSurfaces(session);
    const events = purchaseEventsFor(session);
    click('<button id="b" data-surface="store_cta">Buy</button>', "#b");
    events.emit("start", { referenceName: "primary" });
    advance(CLICK_WINDOW_MS + 1);
    recordRoute(session, "after");
    events.emit("complete", { referenceName: "primary" });
    events.emit("start", { referenceName: "primary" });
    stop();

    expect(
      session.customPlacement.mock.calls.map(([name, params]) => [name, params?.surface]),
    ).toEqual([
      ["sw_purchase_start", "store_cta"],
      ["sw_purchase_complete", "store_cta"],
      ["sw_purchase_start", "after"],
    ]);
  });

  it("falls back to the reference when the product is unknown", () => {
    const session = fakeSession();
    const stop = trackPurchaseSurfaces(session);
    purchaseEventsFor(session).emit("start", { referenceName: "ghost", attempt: {} });
    stop();

    expect(session.customPlacement.mock.calls[0]?.[1]).toMatchObject({ product_id: "ghost" });
  });

  it("stops posting once unsubscribed", () => {
    const session = fakeSession();
    trackPurchaseSurfaces(session)();
    purchaseEventsFor(session).emit("start", { referenceName: "primary", attempt: {} });

    expect(session.customPlacement).not.toHaveBeenCalled();
  });
});

describe("captureSurface", () => {
  it("keeps the button's text from when it was captured", () => {
    click('<button id="b">Start trial</button>', "#b");
    const surface = captureSurface({});
    document.querySelector("#b")!.textContent = "Processing…";
    expect(surface()).toEqual({ surface: "Start trial", surfaceSource: "button_text" });
  });

  it("ignores a click made after capture when there was none before", () => {
    const session = {};
    recordRoute(session, "plans");
    const surface = captureSurface(session);
    click('<button id="b" data-surface="later">Later</button>', "#b");
    expect(surface()).toEqual({ surface: "plans", surfaceSource: "route" });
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

describe("resolveSurface", () => {
  it("prefers a trimmed explicit surface", () => {
    expect(resolveSurface({}, "  hero ")).toEqual({ surface: "hero", surfaceSource: "explicit" });
  });

  it("ignores a blank explicit surface", () => {
    expect(resolveSurface({}, "  ")).toEqual({ surface: "paywall", surfaceSource: "route" });
  });

  it("reads an aria-label when the button has no text", () => {
    click('<button id="b" aria-label="Subscribe"><svg></svg></button>', "#b");
    expect(resolveSurface({})).toEqual({ surface: "Subscribe", surfaceSource: "button_text" });
  });

  it("falls to the route for a button with no text and no label", () => {
    click('<button id="b"><svg></svg></button>', "#b");
    expect(resolveSurface({})).toEqual({ surface: "paywall", surfaceSource: "route" });
  });

  it("ignores a click whose target is not an element", () => {
    fireEvent.click(document);
    expect(resolveSurface({})).toEqual({ surface: "paywall", surfaceSource: "route" });
  });

  it("reads an input button's value and caps the text", () => {
    click(`<input id="b" type="submit" value="${"x".repeat(80)}" />`, "#b");
    expect(resolveSurface({}).surface).toHaveLength(64);
  });

  it("falls to the route when the click hit no button", () => {
    const session = {};
    recordRoute(session, "plans");
    click("<p id='p'>text</p>", "#p");
    expect(resolveSurface(session)).toEqual({ surface: "plans", surfaceSource: "route" });
    expect(currentRoute({})).toBe("paywall");
  });

  it("stamps an explicit surface onto the attempt", () => {
    const plain: PurchaseAttempt = {};
    stampSurface({}, plain, "hero");
    expect(plain).toEqual({ surface: "hero", surfaceSource: "explicit" });
  });
});
