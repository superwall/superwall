import { act, fireEvent, renderHook } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuperwallProvider } from "../../src";
import { usePurchase } from "../../src/hooks";
import { purchaseEventsFor, joinAttempt, type PurchaseAttempt } from "../../src/checkout/events";
import {
  ABANDON_WINDOW_MS,
  CLICK_WINDOW_MS,
  currentRoute,
  recordRoute,
  resolveSurface,
  stampSurface,
  trackPurchaseSurfaces,
} from "../../src/checkout/surface";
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
  const { transport, delegate } = createHost(host);
  const wrapper = ({ children }: React.PropsWithChildren) => (
    <SuperwallProvider config={testConfig} transport={transport}>
      {children}
    </SuperwallProvider>
  );
  const rendered = renderHook(() => usePurchase(), { wrapper });
  return { ...rendered, placements: () => placementsOf(delegate.calls) };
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
        },
      },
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

  it("stamps a framework surface with its own source", () => {
    const attempt: PurchaseAttempt = {};
    stampSurface({}, attempt, "apple_pay", "framework");
    expect(attempt).toEqual({ surface: "apple_pay", surfaceSource: "framework" });
    const plain: PurchaseAttempt = {};
    stampSurface({}, plain, "hero");
    expect(plain).toEqual({ surface: "hero", surfaceSource: "explicit" });
  });
});
