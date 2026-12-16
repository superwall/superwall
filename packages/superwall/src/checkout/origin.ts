import { productIdFor, type SuperwallConfig, type SuperwallProduct } from "@superwall/runtime";
import {
  leadOf,
  purchaseEventsFor,
  type PurchaseAttempt,
  type PurchaseEvent,
  type PurchaseEventPayload,
} from "./events";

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

export type ResolvedOrigin = { origin: string; originSource: PurchaseOriginSource };

export const PURCHASE_PLACEMENTS = {
  start: "sw_purchase_start",
  complete: "sw_purchase_complete",
  abandon: "sw_purchase_abandon",
  failure: "sw_purchase_fail",
} as const;

export const CLICK_WINDOW_MS = 1000;
const BUTTON_TEXT_LIMIT = 64;
const FALLBACK_ROUTE = "paywall";

type OriginSession = {
  getSnapshot: () => {
    productsByReference: Readonly<Record<string, Pick<SuperwallProduct, "productId"> | undefined>>;
    config?: Pick<SuperwallConfig, "products">;
  };
  customPlacement: (name: string, params?: Record<string, unknown>) => void;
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
} as const;

export const checkoutOfMode = (mode: string): PurchaseCheckout => {
  if (mode === "applePay") return "apple_pay";
  if (mode === "external") return "hosted";
  return "sheet";
};

type Tracked = { started?: boolean; ended?: boolean };

const tracked = new WeakMap<PurchaseAttempt, Tracked>();

const stateOf = (lead: PurchaseAttempt): Tracked => {
  const existing = tracked.get(lead);
  if (existing !== undefined) return existing;
  const created: Tracked = {};
  tracked.set(lead, created);
  return created;
};

export const continueAttempt = (
  from: PurchaseAttempt | undefined,
  to: PurchaseAttempt,
  checkout: PurchaseCheckout,
) => {
  if (from === undefined) return;
  const lead = leadOf(from);
  lead.checkout = checkout;
  if (to.origin !== undefined) {
    lead.origin = to.origin;
    lead.originSource = to.originSource;
  } else {
    to.origin = lead.origin;
    to.originSource = lead.originSource;
  }
  to.checkout = checkout;
  tracked.set(to, stateOf(lead));
};

export const trackPurchaseOrigins = (session: OriginSession): (() => void) => {
  installClickCapture();
  const events = purchaseEventsFor(session);
  const unattributed = new Map<string, PurchaseAttempt>();
  const failures = new WeakMap<PurchaseAttempt, WeakSet<object>>();

  const attemptFor = (event: PurchaseEvent, referenceName: string, given?: PurchaseAttempt) => {
    if (given !== undefined) return leadOf(given);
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
    lead: PurchaseAttempt,
    payload: PurchaseEventPayload["start"],
    reason?: string,
  ): Record<string, unknown> => {
    if (lead.origin === undefined) stampOrigin(session, lead);
    return {
      origin: lead.origin,
      origin_source: lead.originSource,
      product_id: productIdOf(payload),
      route: currentRoute(session),
      ...(lead.checkout === undefined ? {} : { checkout: lead.checkout }),
      ...(reason === undefined ? {} : { reason }),
    };
  };

  const post = (
    event: keyof typeof PURCHASE_PLACEMENTS,
    lead: PurchaseAttempt,
    payload: PurchaseEventPayload["start"],
    reason?: string,
  ) => session.customPlacement(PURCHASE_PLACEMENTS[event], paramsOf(lead, payload, reason));

  const pendingStarts = new Set<() => void>();
  const flushStarts = () => {
    for (const report of pendingStarts) report();
  };

  const settle = (event: "complete" | "abandon") => (payload: PurchaseEventPayload["start"]) => {
    flushStarts();
    const lead = attemptFor(event, payload.referenceName, payload.attempt);
    const state = stateOf(lead);
    if (state.ended) return;
    state.ended = true;
    if (payload.attempt === undefined) unattributed.delete(payload.referenceName);
    post(event, lead, payload);
  };

  const unsubscribers = [
    events.on("start", (payload) => {
      const own = attemptFor("start", payload.referenceName, payload.attempt);
      const params = stateOf(own).started ? undefined : paramsOf(own, payload);
      const report = () => {
        if (!pendingStarts.delete(report) || params === undefined) return;
        const lead = payload.attempt === undefined ? own : leadOf(payload.attempt);
        const state = stateOf(lead);
        if (state.started) return;
        state.started = true;
        session.customPlacement(PURCHASE_PLACEMENTS.start, params);
      };
      pendingStarts.add(report);
      queueMicrotask(report);
    }),
    events.on("complete", settle("complete")),
    events.on("abandon", settle("abandon")),
    events.on("failure", (payload) => {
      flushStarts();
      const lead = attemptFor("failure", payload.referenceName, payload.attempt);
      if (stateOf(lead).ended) return;
      const seen = failures.get(lead) ?? new WeakSet<object>();
      failures.set(lead, seen);
      if (seen.has(payload.failure)) return;
      seen.add(payload.failure);
      post("failure", lead, payload, payload.failure.reason);
    }),
  ];

  return () => {
    flushStarts();
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
};
