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

export const STUDIO_APP_LINK = "superwall-studio://teleport";

export const STUDIO_RETURN_LINK_KEY = "sw_return_link";

export type StudioReturnLink = "universal" | "scheme" | "none";

export const studioReturnLink = (): StudioReturnLink => {
  const value = new URL(window.location.href).searchParams.get(STUDIO_RETURN_LINK_KEY);
  return value === "scheme" || value === "none" ? value : "universal";
};

type ReturnReason = "purchased" | "closed";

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

const returns = new WeakMap<
  object,
  { intercepts: (depth: number) => boolean; takesBack: () => boolean }
>();

export const studioInterceptsReturn = (paywall: object, depth: number): boolean =>
  returns.get(paywall)?.intercepts(depth) ?? false;

export const studioTakesBack = (paywall: object): boolean =>
  returns.get(paywall)?.takesBack() ?? false;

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
  pushed?: boolean;
  data?: TeleportData;
  failed?: TeleportOutcome;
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
  let asking: { dim: ReturnDim; answered: () => void; half: WebHalf } | undefined;
  let leavingNow = false;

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
      left.settle(left.failed ?? "abandoned");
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
    if (settings()?.completion !== "direct" || studioReturnLink() === "none") {
      showSuccess(half);
      return;
    }
    openApp(
      half,
      "purchased",
      undefined,
      () => {
        if (web === half) showSuccess(half);
      },
      true,
    );
  };

  const openApp = (
    half: WebHalf,
    reason: ReturnReason,
    data?: TeleportData,
    cancelled?: () => void,
    unprompted = false,
  ) => {
    if (data !== undefined) half.data = data;
    const link = studioReturnLink();
    if (link === "none") return;
    if (link === "universal" && !unprompted) {
      goBack(half);
      return;
    }
    stopAsking();
    const copy = copyFor();
    const dim = createReturnDim(studioPromptView);
    dim.showHint(copy.returning[reason], copy.dir ?? "ltr");
    const answered = () => {
      stopAsking();
      cancelled?.();
    };
    asking = { dim, answered, half };
    window.addEventListener("focus", answered);
    paywall.postMessage({
      event_name: "open_deep_link",
      link: `${STUDIO_APP_LINK}?reason=${reason}`,
    });
  };

  const showSuccess = (half: WebHalf) => {
    const copy = copyFor();
    const returnable = studioReturnLink() !== "none";
    clearSuccess();
    success = createTeleportScreen({
      surface: "page",
      role: "status",
      title: copy.success.title,
      body: returnable ? copy.success.body : copy.success.bodyNoReturn,
      dir: copy.dir ?? "ltr",
      status: "success",
      footer: { label: copy.success.poweredBy, href: poweredByHref() },
      actions: returnable
        ? [
            {
              label: copy.success.action,
              kind: "primary",
              onClick: () => openApp(half, "purchased"),
            },
          ]
        : [],
    });
  };

  function goBack(half: WebHalf) {
    const router = inlineRouters.get(paywall);
    if (web !== half || router === undefined) return;
    leavingNow = true;
    try {
      router.back(depth - half.depth + 1);
    } finally {
      leavingNow = false;
    }
  }

  returns.set(paywall, {
    intercepts: (at) => {
      const half = web;
      if (half === undefined || leavingNow || at >= half.depth) return false;
      if (studioReturnLink() === "universal") return false;
      openApp(half, "closed");
      return true;
    },
    takesBack: () => {
      const half = asking?.half ?? web;
      if (half === undefined || leaving === half) return false;
      stopAsking();
      if (!half.pushed) {
        backInApp();
        return true;
      }
      goBack(half);
      return true;
    },
  });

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
      let outcome!: Promise<TeleportOutcome>;
      const half: WebHalf = (web = {
        depth: depth + 1,
        settle: () => {},
        ...(request.attempt === undefined ? {} : { attempt: request.attempt }),
        ...(request.productReference === undefined
          ? {}
          : { productReference: request.productReference }),
      });
      outcome = new Promise<TeleportOutcome>((resolve) => {
        half.settle = resolve;
      });
      webDepths.set(paywall, half.depth);
      paywall.postMessage({
        event_name: "open_url_external",
        url: studioTeleportUrl(target, request.productReference),
        teleport: true,
      });
      afterSwitch(() => {
        if (web !== half || leaving === half) return;
        half.pushed = true;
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
      result.then(
        (bought) => {
          if (bought.status === "failed") half.failed = { reference, result, reported: true };
          if (bought.status !== "completed") return;
          half.settle({ reference, result, reported: true });
          if (web === half && leaving !== half) completed(half);
        },
        () => {},
      );
      return result;
    },
    returnToApp: (data) => {
      if (web !== undefined) openApp(web, "closed", data);
    },
    open: () => {},
    cancel: () => {},
    fallback: () => undefined,
    showWaitingScreen: async () => false,
    handleReturn: async () => false,
    attach: (session) => session.on("paywall_close", backInApp),
  };
};
