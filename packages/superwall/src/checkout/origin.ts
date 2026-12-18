import {
  productIdFor,
  type SuperwallConfig,
  type SuperwallProduct,
  type TPurchaseEventName,
} from "@superwall/runtime";
import {
  leadOf,
  purchaseEventsFor,
  type PurchaseAttempt,
  type PurchaseEvent,
  type PurchaseEventPayload,
} from "./events";
import { hostOf, type SuperwallHost } from "../host";

export type PurchaseOriginSource =
  | "explicit"
  | "framework"
  | "data_attribute"
  | "button_text"
  | "route";

export type PurchaseCheckout =
  | "store"
  | "sheet"
  | "apple_pay"
  | "hosted"
  | "elements"
  | "teleport"
  | "teleport_in_app_fallback"
  | "teleport_hand_off"
  | "custom_store";

export type AbandonReason =
  | "cancel"
  | "returned_unpaid"
  | "expired"
  | "replaced"
  | "offer_changed"
  | "paid_in_app"
  | "handed_off";

export type ResolvedOrigin = { origin: string; originSource: PurchaseOriginSource };

export const PURCHASE_PLACEMENTS = {
  start: "sw_purchase_start",
  complete: "sw_purchase_complete",
  abandon: "sw_purchase_abandon",
  failure: "sw_purchase_fail",
} as const;

const EVENT_HOSTS: ReadonlySet<SuperwallHost> = new Set(["web-paywall", "web-teleport", "web-sdk"]);

export const CLICK_WINDOW_MS = 1000;
const BUTTON_TEXT_LIMIT = 64;
const FALLBACK_ROUTE = "paywall";

type OriginSession = {
  getSnapshot: () => {
    productsByReference: Readonly<Record<string, Pick<SuperwallProduct, "productId"> | undefined>>;
    config?: Pick<SuperwallConfig, "products">;
  };
  customPlacement: (name: string, params?: Record<string, unknown>) => void;
  purchaseEvent: (name: TPurchaseEventName, params?: Record<string, unknown>) => void;
};

let lastClick: { target: Element; at: number } | undefined;
let clickCaptureInstalled = false;

const recordClick = (event: Event) => {
  const { target } = event;
  if (!(target instanceof Element)) return;
  lastClick = { target, at: Date.now() };
};

export const installClickCapture = () => {
  if (clickCaptureInstalled || typeof document === "undefined") return;
  clickCaptureInstalled = true;
  document.addEventListener("click", recordClick, true);
};

const recentClick = (): Element | undefined =>
  lastClick !== undefined && Date.now() - lastClick.at <= CLICK_WINDOW_MS
    ? lastClick.target
    : undefined;

const BUTTON_SELECTOR = 'button, a, [role="button"], input[type="submit"], input[type="button"]';

const textOf = (element: Element): string | undefined => {
  const value =
    element instanceof HTMLInputElement ? element.value : [element.textContent].join("");
  const text = value.replace(/\s+/g, " ").trim();
  const label = text === "" ? (element.getAttribute("aria-label") ?? "").trim() : text;
  return label === "" ? undefined : label.slice(0, BUTTON_TEXT_LIMIT);
};

const routes = new WeakMap<object, string>();

export const recordRoute = (session: object, name: string) => {
  routes.set(session, name);
};

export const currentRoute = (session: object): string => routes.get(session) ?? FALLBACK_ROUTE;

type ClickSnapshot = { tagged?: string; text?: string };

const snapshotClick = (clicked: Element | undefined): ClickSnapshot => {
  const tagged = clicked?.closest("[data-origin]")?.getAttribute("data-origin")?.trim();
  const button = clicked?.closest(BUTTON_SELECTOR);
  return { tagged: tagged || undefined, text: button ? textOf(button) : undefined };
};

const resolveFrom = (session: object, explicit: string | undefined, click: ClickSnapshot) => {
  const trimmed = explicit?.trim();
  if (trimmed) return { origin: trimmed, originSource: "explicit" } as const;
  if (click.tagged !== undefined)
    return { origin: click.tagged, originSource: "data_attribute" } as const;
  if (click.text !== undefined) return { origin: click.text, originSource: "button_text" } as const;
  return { origin: currentRoute(session), originSource: "route" } as const;
};

export const resolveOrigin = (
  session: object,
  explicit?: string,
  clicked: Element | undefined = recentClick(),
): ResolvedOrigin => resolveFrom(session, explicit, snapshotClick(clicked));

export const applyOrigin = (attempt: PurchaseAttempt, resolved: ResolvedOrigin) => {
  attempt.origin = resolved.origin;
  attempt.originSource = resolved.originSource;
};

export const captureOrigin = (session: object, explicit?: string) => {
  const click = snapshotClick(recentClick());
  return (): ResolvedOrigin => resolveFrom(session, explicit, click);
};

export const stampOrigin = (session: object, attempt: PurchaseAttempt, explicit?: string) =>
  applyOrigin(attempt, resolveOrigin(session, explicit));

export const FRAMEWORK_ORIGINS = {
  express: "express_checkout",
  teleportPayInApp: "sw_teleport_pay_in_app",
  teleportCancel: "sw_teleport_cancel",
} as const;

export const checkoutOfMode = (mode: string): PurchaseCheckout => {
  if (mode === "applePay") return "apple_pay";
  if (mode === "external") return "hosted";
  return "sheet";
};

type Tracked = {
  started?: PurchaseEventPayload["start"];
  ended?: boolean;
};

const tracked = new WeakMap<PurchaseAttempt, Tracked>();

const stateOf = (unit: PurchaseAttempt): Tracked => {
  const existing = tracked.get(unit);
  if (existing !== undefined) return existing;
  const created: Tracked = {};
  tracked.set(unit, created);
  return created;
};

const unitOf = (attempt: PurchaseAttempt): PurchaseAttempt =>
  attempt.separate ? attempt : leadOf(attempt);

export const markAbandon = (attempt: PurchaseAttempt | undefined, reason: AbandonReason) => {
  if (attempt === undefined) return;
  leadOf(attempt).abandonReason ??= reason;
};

export const cancelOrigin = (attempt: PurchaseAttempt | undefined) => {
  if (attempt === undefined) return;
  const lead = leadOf(attempt);
  lead.openedBy ??= lead.origin;
  lead.origin = FRAMEWORK_ORIGINS.teleportCancel;
  lead.originSource = "framework";
  lead.abandonReason ??= "cancel";
};

export const branchAttempt = (
  from: PurchaseAttempt | undefined,
  to: PurchaseAttempt,
  checkout: PurchaseCheckout,
  reason: AbandonReason,
) => {
  to.checkout = checkout;
  to.separate = true;
  if (from === undefined) return;
  const lead = leadOf(from);
  to.openedBy = lead.origin;
  to.closes = lead;
  lead.abandonReason ??= reason;
};

const abandonParams = (unit: PurchaseAttempt) =>
  unit.abandonReason === undefined ? {} : { abandon_reason: unit.abandonReason };

export const trackPurchaseOrigins = (session: OriginSession): (() => void) => {
  installClickCapture();
  const events = purchaseEventsFor(session);
  const unattributed = new Map<string, PurchaseAttempt>();
  const failures = new WeakMap<PurchaseAttempt, WeakSet<object>>();

  const attemptFor = (event: PurchaseEvent, referenceName: string, given?: PurchaseAttempt) => {
    if (given !== undefined) return unitOf(given);
    const known = unattributed.get(referenceName);
    if (known !== undefined && event !== "start") return known;
    const fresh: PurchaseAttempt = {};
    unattributed.set(referenceName, fresh);
    return fresh;
  };

  const productIdOf = ({ referenceName, product }: PurchaseEventPayload["start"]) => {
    const snapshot = session.getSnapshot();
    const slot = snapshot.config?.products?.[referenceName];
    return (
      product?.productId ??
      snapshot.productsByReference[referenceName]?.productId ??
      (slot === undefined ? undefined : productIdFor(slot)) ??
      referenceName
    );
  };

  const paramsOf = (
    unit: PurchaseAttempt,
    payload: PurchaseEventPayload["start"],
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => {
    if (unit.origin === undefined) stampOrigin(session, unit);
    return {
      origin: unit.origin,
      origin_source: unit.originSource,
      product_id: productIdOf(payload),
      route: currentRoute(session),
      ...(unit.checkout === undefined ? {} : { checkout: unit.checkout }),
      ...(unit.openedBy === undefined ? {} : { opened_by: unit.openedBy }),
      ...extra,
    };
  };

  const place = (event: keyof typeof PURCHASE_PLACEMENTS, params: Record<string, unknown>) => {
    const name = PURCHASE_PLACEMENTS[event];
    if (EVENT_HOSTS.has(hostOf())) session.purchaseEvent(name, params);
    else session.customPlacement(name, params);
  };

  const post = (
    event: keyof typeof PURCHASE_PLACEMENTS,
    unit: PurchaseAttempt,
    payload: PurchaseEventPayload["start"],
    extra?: Record<string, unknown>,
  ) => place(event, paramsOf(unit, payload, extra));

  const close = (closed: PurchaseAttempt) => {
    const state = stateOf(closed);
    if (state.started === undefined || state.ended) return;
    state.ended = true;
    post("abandon", closed, state.started, abandonParams(closed));
  };

  const pendingStarts = new Set<() => void>();
  const flushStarts = () => {
    for (const report of pendingStarts) report();
  };

  const settle = (event: "complete" | "abandon") => (payload: PurchaseEventPayload["start"]) => {
    flushStarts();
    const unit = attemptFor(event, payload.referenceName, payload.attempt);
    const state = stateOf(unit);
    if (state.ended) return;
    state.ended = true;
    if (payload.attempt === undefined) unattributed.delete(payload.referenceName);
    post(event, unit, payload, event === "abandon" ? abandonParams(unit) : {});
  };

  const unsubscribers = [
    events.on("start", (payload) => {
      const own = attemptFor("start", payload.referenceName, payload.attempt);
      const params = paramsOf(own, payload);
      const report = () => {
        if (!pendingStarts.delete(report)) return;
        const unit = payload.attempt === undefined ? own : unitOf(payload.attempt);
        const state = stateOf(unit);
        if (state.started) return;
        state.started = payload;
        if (unit.closes !== undefined) close(unit.closes);
        place("start", params);
      };
      pendingStarts.add(report);
      queueMicrotask(report);
    }),
    events.on("complete", settle("complete")),
    events.on("abandon", settle("abandon")),
    events.on("failure", (payload) => {
      flushStarts();
      const unit = attemptFor("failure", payload.referenceName, payload.attempt);
      if (stateOf(unit).ended) return;
      const seen = failures.get(unit) ?? new WeakSet<object>();
      failures.set(unit, seen);
      if (seen.has(payload.failure)) return;
      seen.add(payload.failure);
      post("failure", unit, payload, { reason: payload.failure.reason });
    }),
  ];

  return () => {
    flushStarts();
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
};
