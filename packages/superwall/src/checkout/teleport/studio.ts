import { teleportOf } from "@superwall/runtime";
import { asString } from "../api/decode";
import { platformOf } from "../../device";
import { joinAttempt, type PurchaseAttempt } from "../events";
import type { PurchaseOutcome } from "../types";
import { NAV_QUERY_KEY, TAPPED_PRODUCT_QUERY_KEY } from "./boot";
import { teleportCopyFor } from "./copy";
import {
  createReturnDim,
  createTeleportScreen,
  poweredByHref,
  type PromptView,
  type ReturnDim,
  type TeleportScreen,
} from "./screen";
import {
  createStatusStore,
  type AppTeleport,
  type TeleportData,
  type TeleportOutcome,
  type TeleportSession,
} from "./teleporter";

export type InlineRouter = {
  check: (route: string) => void;
  push: (route: string) => void;
  back: (count: number) => void;
};

export const STUDIO_APP_LINK = "superwall-studio://teleport?reason=purchased";

const SAFARI_STATUS_BAR = 62;

const SAFARI_BOTTOM_BAR = 98;

export const studioPromptView = (): PromptView => ({
  userAgent: navigator.userAgent,
  language: navigator.language,
  innerWidth: window.innerWidth,
  innerHeight: window.innerHeight,
  screenWidth: window.innerWidth,
  screenHeight: window.innerHeight + SAFARI_STATUS_BAR + SAFARI_BOTTOM_BAR,
});

const inlineRouters = new WeakMap<object, InlineRouter>();

const webDepths = new WeakMap<object, number>();

const webShown = new WeakMap<object, boolean>();

export const STUDIO_SWITCH_FALLBACK_MS = 800;

export const studioShowsWebHalf = (paywall: object): boolean => webShown.get(paywall) === true;

const afterSwitch = (run: () => void): void => {
  const go = () => {
    window.removeEventListener("resize", go);
    clearTimeout(timer);
    run();
  };
  const timer = setTimeout(go, STUDIO_SWITCH_FALLBACK_MS);
  window.addEventListener("resize", go);
};

export const leavesInlineTeleport = (paywall: object, depth: number): boolean => {
  const at = webDepths.get(paywall);
  return at !== undefined && depth < at;
};

export const provideInlineRouter = (paywall: object, router: InlineRouter): (() => void) => {
  inlineRouters.set(paywall, router);
  return () => {
    if (inlineRouters.get(paywall) === router) inlineRouters.delete(paywall);
  };
};

type WebHalf = {
  depth: number;
  productReference?: string;
  attempt?: PurchaseAttempt;
  data?: TeleportData;
  settle: (outcome: TeleportOutcome) => void;
};

export const studioTeleportUrl = (route: string, productReference?: string): string => {
  const url = new URL(window.location.href);
  url.searchParams.set(NAV_QUERY_KEY, route);
  if (productReference !== undefined)
    url.searchParams.set(TAPPED_PRODUCT_QUERY_KEY, productReference);
  return url.toString();
};

export const createStudioTeleporter = (paywall: TeleportSession): AppTeleport => {
  const store = createStatusStore({ status: "idle" });
  const settings = () => teleportOf(paywall.getSnapshot().config?.teleport);
  let route: string | undefined;
  let depth = 0;
  let web: WebHalf | undefined;
  let success: TeleportScreen | undefined;
  let asking: { dim: ReturnDim; answered: () => void } | undefined;

  const show = (on: boolean) => {
    if (studioShowsWebHalf(paywall) === on) return;
    webShown.set(paywall, on);
    store.notify();
  };

  const clearSuccess = () => {
    success?.remove({ instant: true });
    success = undefined;
  };

  const stopAsking = () => {
    if (asking === undefined) return;
    window.removeEventListener("focus", asking.answered);
    asking.dim.remove();
    asking = undefined;
  };

  let leaving: WebHalf | undefined;

  const backInApp = () => {
    const left = web;
    if (left === undefined || leaving === left) return;
    leaving = left;
    webDepths.delete(paywall);
    afterSwitch(() => {
      leaving = undefined;
      web = undefined;
      stopAsking();
      clearSuccess();
      store.setStatus({ status: "idle" });
      show(false);
      store.emit("return");
      if (left.data !== undefined) store.emit("data", left.data);
      left.settle("abandoned");
    });
  };

  const copyFor = () =>
    teleportCopyFor(asString(paywall.getSnapshot().device.deviceLocale) || undefined);

  const completed = (half: WebHalf) => {
    store.setStatus({
      status: "completed",
      paidElsewhere: false,
      ...(half.productReference === undefined ? {} : { productReference: half.productReference }),
    });
    store.emit("complete");
    if (settings()?.completion === "direct") {
      askToOpenApp(half);
      return;
    }
    showSuccess(half);
  };

  const askToOpenApp = (half: WebHalf) => {
    const copy = copyFor();
    const dim = createReturnDim(studioPromptView);
    dim.showHint(copy.returning.purchased, copy.dir ?? "ltr");
    const answered = () => {
      stopAsking();
      if (web === half) showSuccess(half);
    };
    asking = { dim, answered };
    window.addEventListener("focus", answered);
    paywall.postMessage({ event_name: "open_deep_link", link: STUDIO_APP_LINK });
  };

  const showSuccess = (half: WebHalf) => {
    const copy = copyFor();
    clearSuccess();
    success = createTeleportScreen({
      surface: "page",
      role: "status",
      title: copy.success.title,
      body: copy.success.body,
      dir: copy.dir ?? "ltr",
      status: "success",
      footer: { label: copy.success.poweredBy, href: poweredByHref() },
      actions: [{ label: copy.success.action, kind: "primary", onClick: () => goBack(half) }],
    });
  };

  function goBack(half: WebHalf, data?: TeleportData) {
    const router = inlineRouters.get(paywall);
    if (web !== half || router === undefined) return;
    if (data !== undefined) half.data = data;
    router.back(depth - half.depth + 1);
  }

  const available = () =>
    web === undefined &&
    settings() !== undefined &&
    platformOf(paywall.getSnapshot().device) === "ios" &&
    inlineRouters.has(paywall);

  return {
    kind: "app",
    getStatus: store.getStatus,
    subscribe: store.subscribe,
    on: store.on,
    available,
    landed: (name, at = depth) => {
      route = name;
      depth = at;
      if (web !== undefined && at < web.depth) backInApp();
    },
    begin: (request) => {
      const router = inlineRouters.get(paywall);
      const target = request.route ?? settings()?.route ?? route;
      if (!available() || router === undefined || target === undefined) {
        return Promise.resolve("failed");
      }
      router.check(target);
      let half: WebHalf | undefined;
      const outcome = new Promise<TeleportOutcome>((resolve) => {
        half = web = {
          depth: depth + 1,
          settle: resolve,
          ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
          ...(request.productReference === undefined
            ? {}
            : { productReference: request.productReference }),
        };
      });
      if (half !== undefined) webDepths.set(paywall, half.depth);
      paywall.postMessage({
        event_name: "open_url_external",
        url: studioTeleportUrl(target, request.productReference),
        teleport: true,
      });
      afterSwitch(() => {
        if (web !== half || leaving === half) return;
        show(true);
        router.push(target);
      });
      store.setStatus(
        request.productReference === undefined
          ? { status: "arrived" }
          : { status: "arrived", productReference: request.productReference },
      );
      store.emit("open");
      return outcome;
    },
    prefetch: () => {},
    beginPresentation: () => {},
    endPresentation: backInApp,
    refreshIntroductoryOffer: () => {},
    inFlight: () => web !== undefined,
    handOff: <T extends { status: PurchaseOutcome }>(
      reference: string,
      purchase: () => Promise<T>,
      attempt?: PurchaseAttempt,
    ): Promise<T> => {
      const half = web;
      const result = purchase();
      if (half === undefined) return result;
      joinAttempt(half.attempt, attempt);
      half.settle({ reference, result, reported: true });
      result.then(
        (bought) => {
          if (bought.status === "completed" && web === half && leaving !== half) completed(half);
        },
        () => {},
      );
      return result;
    },
    returnToApp: (data) => {
      if (web !== undefined) goBack(web, data);
    },
    open: () => {},
    cancel: () => {},
    fallback: () => undefined,
    showWaitingScreen: async () => false,
    handleReturn: async () => false,
    attach: (session) => session.on("paywall_close", backInApp),
  };
};
