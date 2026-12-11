import * as React from "react";
import type { HostProduct, PurchaseOutcome } from "@superwall/host";
import type { PaymentDomains, ReturnLink } from "./contract";
import type { StudioCheckout } from "./surfaces";
import { paymentDomainWarning } from "./paymentDomains";
import type { PreviewPlace, TeleportTracker } from "./teleport";

export type PurchaseSheetKind = "applePay" | "appStore" | "playStore";

export type PurchaseCheckout = PurchaseSheetKind | "embedded" | "hosted" | "customStore";

export type PurchaseSheetContext = {
  platform: "iOS" | "Android";
  web: boolean;
  place: PreviewPlace;
  checkout?: StudioCheckout;
  applePayOff?: boolean;
  appName?: string;
  appIcon?: string;
  paymentDomains?: PaymentDomains;
  appReturnLink?: ReturnLink;
};

export type PurchaseSheet = {
  id: number;
  kind: PurchaseSheetKind;
  product: HostProduct;
  platform: "iOS" | "Android";
  appName?: string;
  appIcon?: string;
  wallet?: boolean;
  inBrowser?: boolean;
  teleported?: boolean;
};

const STRIPE_PRODUCT = /^(stripe\|)?(test|live):price_[^:]+/;
const CUSTOM_PRODUCT = /^custom\|.+/;

export type PurchaseRoute = PurchaseSheetKind | "external";

export const checkoutFor = (productId: string, context: PurchaseSheetContext): PurchaseCheckout => {
  if (CUSTOM_PRODUCT.test(productId)) return "customStore";
  if (STRIPE_PRODUCT.test(productId)) {
    const ios = context.platform === "iOS";
    const wallet = ios && context.applePayOff !== true;
    if (context.place.where === "browser") {
      return context.checkout === "sheet" || !wallet ? "embedded" : "applePay";
    }
    if (context.web) return wallet && context.checkout === "applePay" ? "applePay" : "embedded";
    return ios ? "hosted" : "embedded";
  }
  return context.platform === "Android" ? "playStore" : "appStore";
};

const DRAWN: ReadonlySet<PurchaseCheckout> = new Set(["applePay", "appStore", "playStore"]);

export const sheetFor = (productId: string, context: PurchaseSheetContext): PurchaseRoute => {
  const checkout = checkoutFor(productId, context);
  return DRAWN.has(checkout) ? (checkout as PurchaseSheetKind) : "external";
};

const RETURN_LINK_WARNING: Partial<Record<ReturnLink, string>> = {
  scheme:
    "This app has only a URL scheme, so on a device Safari asks to open it before returning. Pick “URL scheme only” under Variables › App › returnLink to see it.",
  none: "This app has no universal link or URL scheme in its settings, so on a device Safari can't return to it after a purchase. Pick “None” under Variables › App › returnLink to see it.",
};

export type OpenAppPrompt = { id: number; appName?: string };

export type PurchaseSheetStore = {
  getSnapshot: () => PurchaseSheet | undefined;
  getWarnings: () => readonly string[];
  getPrompt: () => OpenAppPrompt | undefined;
  askToOpenApp: () => void;
  answerPrompt: () => void;
  getPurchased: () => PurchaseSheet | undefined;
  subscribe: (listener: () => void) => () => void;
  open: (product: HostProduct) => Promise<PurchaseOutcome> | undefined;
  settle: (outcome: PurchaseOutcome) => void;
  acknowledge: () => void;
  placeChanged: (place: PreviewPlace) => void;
  reset: () => void;
};

const DEFAULT_CONTEXT: PurchaseSheetContext = {
  platform: "iOS",
  web: false,
  place: { where: "app", teleported: false },
};

export const createPurchaseSheetStore = (
  context: () => PurchaseSheetContext = () => DEFAULT_CONTEXT,
): PurchaseSheetStore => {
  let sheet: PurchaseSheet | undefined;
  let purchased: PurchaseSheet | undefined;
  let inSafari: PurchaseSheet | undefined;
  let answer: ((outcome: PurchaseOutcome) => void) | undefined;
  let opened = 0;
  let prompt: OpenAppPrompt | undefined;
  let warnings: readonly string[] = [];
  const warned = new Set<string>();
  let warnedFor = "";
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const settle = (outcome: PurchaseOutcome) => {
    const resolve = answer;
    if (resolve === undefined) return;
    if (outcome === "completed" && sheet?.teleported === true) inSafari = sheet;
    else if (outcome === "completed" && sheet?.kind !== "appStore" && sheet?.inBrowser !== true) {
      purchased = sheet;
    }
    sheet = undefined;
    answer = undefined;
    notify();
    resolve(outcome);
  };
  const answerPrompt = () => {
    if (prompt === undefined) return;
    prompt = undefined;
    notify();
  };
  return {
    getSnapshot: () => sheet,
    getWarnings: () => warnings,
    getPrompt: () => prompt,
    askToOpenApp: () => {
      const appName = context().appName;
      opened += 1;
      prompt = { id: opened, ...(appName === undefined ? {} : { appName }) };
      notify();
    },
    answerPrompt,
    getPurchased: () => purchased,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open: (product) => {
      settle("abandoned");
      purchased = undefined;
      inSafari = undefined;
      const current = context();
      opened += 1;
      const checkout = checkoutFor(product.productId, current);
      const kind = sheetFor(product.productId, current);
      const teleported = !current.web && current.place.where === "browser";
      const setting = JSON.stringify(current.paymentDomains ?? null);
      if (setting !== warnedFor) {
        warned.clear();
        warnedFor = setting;
      }
      const found = [
        paymentDomainWarning(current.paymentDomains, checkout),
        teleported && current.appReturnLink !== undefined
          ? RETURN_LINK_WARNING[current.appReturnLink]
          : undefined,
      ].filter((text): text is string => text !== undefined && !warned.has(text));
      for (const text of found) warned.add(text);
      warnings = found;
      if (kind === "external") {
        notify();
        return undefined;
      }
      sheet = {
        id: opened,
        kind,
        product,
        platform: current.platform,
        wallet: current.platform === "iOS" && current.applePayOff !== true,
        ...(current.web || current.place.where === "browser" ? { inBrowser: true } : {}),
        ...(teleported ? { teleported: true } : {}),
        ...(current.appName === undefined ? {} : { appName: current.appName }),
        ...(current.appIcon === undefined ? {} : { appIcon: current.appIcon }),
      };
      const outcome = new Promise<PurchaseOutcome>((resolve) => {
        answer = resolve;
      });
      notify();
      return outcome;
    },
    settle,
    acknowledge: () => {
      if (purchased === undefined) return;
      purchased = undefined;
      notify();
    },
    placeChanged: (place) => {
      if (place.where === "app") {
        answerPrompt();
        if (sheet?.teleported === true) settle("abandoned");
      }
      if (place.where !== "app" || inSafari === undefined) return;
      purchased = inSafari;
      inSafari = undefined;
      notify();
    },
    reset: () => {
      settle("abandoned");
      answerPrompt();
      inSafari = undefined;
      if (purchased === undefined) return;
      purchased = undefined;
      notify();
    },
  };
};

export const usePurchaseSheets = (
  resetKey: string,
  tracker: TeleportTracker,
  context: Omit<PurchaseSheetContext, "place">,
): PurchaseSheetStore => {
  const latest = React.useRef(context);
  latest.current = context;
  const store = React.useMemo(
    () => createPurchaseSheetStore(() => ({ ...latest.current, place: tracker.getSnapshot() })),
    [tracker],
  );
  React.useEffect(() => store.reset, [store, resetKey]);
  React.useEffect(
    () => tracker.subscribe(() => store.placeChanged(tracker.getSnapshot())),
    [store, tracker],
  );
  return store;
};
