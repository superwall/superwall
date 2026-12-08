import * as React from "react";
import type { HostProduct, PurchaseOutcome } from "@superwall/host";
import type { StudioCheckout } from "./surfaces";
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
};

export type PurchaseSheet = {
  id: number;
  kind: PurchaseSheetKind;
  product: HostProduct;
  platform: "iOS" | "Android";
  appName?: string;
  wallet?: boolean;
  inBrowser?: boolean;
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

export type PurchaseSheetStore = {
  getSnapshot: () => PurchaseSheet | undefined;
  getPurchased: () => PurchaseSheet | undefined;
  subscribe: (listener: () => void) => () => void;
  open: (product: HostProduct) => Promise<PurchaseOutcome>;
  settle: (outcome: PurchaseOutcome) => void;
  acknowledge: () => void;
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
  let answer: ((outcome: PurchaseOutcome) => void) | undefined;
  let opened = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const settle = (outcome: PurchaseOutcome) => {
    const resolve = answer;
    if (resolve === undefined) return;
    if (outcome === "completed" && sheet?.kind !== "appStore" && sheet?.inBrowser !== true) {
      purchased = sheet;
    }
    sheet = undefined;
    answer = undefined;
    notify();
    resolve(outcome);
  };
  return {
    getSnapshot: () => sheet,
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
      const current = context();
      opened += 1;
      sheet = {
        id: opened,
        kind: sheetFor(product.productId, current),
        product,
        platform: current.platform,
        wallet: current.platform === "iOS" && current.applePayOff !== true,
        ...(current.web || current.place.where === "browser" ? { inBrowser: true } : {}),
        ...(current.appName === undefined ? {} : { appName: current.appName }),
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
    reset: () => {
      settle("abandoned");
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
  return store;
};
