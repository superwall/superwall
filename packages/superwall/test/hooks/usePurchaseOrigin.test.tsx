import { act, fireEvent, renderHook } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuperwallProvider } from "../../src";
import { usePurchase } from "../../src/hooks";
import { purchaseEventsFor, joinAttempt, type PurchaseAttempt } from "../../src/checkout/events";
import {
  captureOrigin,
  checkoutOfMode,
  CLICK_WINDOW_MS,
  continueAttempt,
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

  it("reports a hand-off under the tapped button's origin, starting nothing new", () => {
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
    continueAttempt(teleport, handed, "teleport_hand_off");
    events.emit("start", { referenceName: "primary", attempt: handed });
    joinAttempt(teleport, handed);
    events.emit("complete", { referenceName: "primary", attempt: handed });
    stop();

    expect(teleport).toMatchObject({
      origin: "Monthly",
      originSource: "button_text",
      checkout: "teleport_hand_off",
    });
    expect(
      session.customPlacement.mock.calls.map(([name, params]) => [
        name,
        params?.origin,
        params?.checkout,
      ]),
    ).toEqual([
      ["sw_purchase_start", "hero", "teleport"],
      ["sw_purchase_complete", "Monthly", "teleport_hand_off"],
    ]);
  });

  it("gives a hand-off with no origin of its own the teleport's", () => {
    const teleport: PurchaseAttempt = { origin: "hero", originSource: "data_attribute" };
    const handed: PurchaseAttempt = {};
    continueAttempt(teleport, handed, "teleport_hand_off");
    expect(handed).toEqual({
      origin: "hero",
      originSource: "data_attribute",
      checkout: "teleport_hand_off",
    });
  });

  it("leaves a hand-off with no teleport attempt as its own purchase", () => {
    const handed: PurchaseAttempt = { origin: "Monthly", originSource: "button_text" };
    continueAttempt(undefined, handed, "teleport_hand_off");
    expect(handed).toEqual({ origin: "Monthly", originSource: "button_text" });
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
