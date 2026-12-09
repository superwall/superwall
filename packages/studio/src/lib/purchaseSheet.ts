import * as React from "react";
import type { HostProduct, PurchaseOutcome } from "@superwall/host";
import type { PaymentDomains } from "./contract";
import type { StudioCheckout } from "./surfaces";
import { paymentDomainWarning } from "./paymentDomains";
import type { PreviewPlace, TeleportTracker } from "./teleport";

export type PurchaseSheetKind =
  | "applePay"
  | "embedded"
  | "hosted"
  | "appStore"
  | "playStore"
  | "customStore";

export type PurchaseSheetContext = {
  platform: "iOS" | "Android";
  web: boolean;
  place: PreviewPlace;
  checkout?: StudioCheckout;
  applePayOff?: boolean;
  appName?: string;
  paymentDomains?: PaymentDomains;
};

export type PurchaseSheet = {
  id: number;
  kind: PurchaseSheetKind;
  product: HostProduct;
  platform: "iOS" | "Android";
  appName?: string;
  wallet?: boolean;
  inBrowser?: boolean;
  teleported?: boolean;
  domainWarning?: string;
};

const STRIPE_PRODUCT = /^(stripe\|)?(test|live):price_[^:]+/;
const CUSTOM_PRODUCT = /^custom\|.+/;

export const sheetFor = (productId: string, context: PurchaseSheetContext): PurchaseSheetKind => {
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

export type OpenAppPrompt = { id: number; appName?: string };

export type PurchaseSheetStore = {
  getSnapshot: () => PurchaseSheet | undefined;
  getPrompt: () => OpenAppPrompt | undefined;
  askToOpenApp: () => void;
  answerPrompt: () => void;
  getPurchased: () => PurchaseSheet | undefined;
  subscribe: (listener: () => void) => () => void;
  open: (product: HostProduct) => Promise<PurchaseOutcome>;
  settle: (outcome: PurchaseOutcome) => void;
  acknowledge: () => void;
  placeChanged: (place: PreviewPlace) => void;
  watchPlace: (listener: (place: PreviewPlace) => void) => () => void;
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
  const warned = new Set<string>();
  const listeners = new Set<() => void>();
  const placeWatchers = new Set<(place: PreviewPlace) => void>();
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
      const kind = sheetFor(product.productId, current);
      const warning = paymentDomainWarning(current.paymentDomains, kind);
      const domainWarning = warning === undefined || warned.has(warning) ? undefined : warning;
      if (domainWarning !== undefined) warned.add(domainWarning);
      sheet = {
        id: opened,
        kind,
        product,
        platform: current.platform,
        wallet: current.platform === "iOS" && current.applePayOff !== true,
        ...(current.web || current.place.where === "browser" ? { inBrowser: true } : {}),
        ...(!current.web && current.place.where === "browser" ? { teleported: true } : {}),
        ...(current.appName === undefined ? {} : { appName: current.appName }),
        ...(domainWarning === undefined ? {} : { domainWarning }),
      };
      const outcome = new Promise<PurchaseOutcome>((resolve) => {
        answer = resolve;
      });
      notify();
      return outcome;
    },
    settle,
    watchPlace: (watcher) => {
      placeWatchers.add(watcher);
      return () => {
        placeWatchers.delete(watcher);
      };
    },
    acknowledge: () => {
      if (purchased === undefined) return;
      purchased = undefined;
      notify();
    },
    placeChanged: (place) => {
      for (const watcher of placeWatchers) watcher(place);
      if (place.where === "app") answerPrompt();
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
