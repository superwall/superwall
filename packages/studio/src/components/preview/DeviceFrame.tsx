import * as React from "react";
import type { HostDelegate, HostState } from "@superwall/host";
import { BrowserChrome } from "./BrowserChrome";
import { DeviceChrome, duoLayout } from "./DeviceChrome";
import { HostedIframe } from "./HostedIframe";
import { HostedCheckout } from "../sheets/HostedCheckout";
import { OpenAppPrompt } from "../sheets/OpenAppPrompt";
import { PurchasedAlert } from "../sheets/PurchasedAlert";
import { PurchaseSheet } from "../sheets/PurchaseSheet";
import type { BrowserLayout, DeviceChromeSpec } from "../../lib/devices";
import { snapshotPage, type PageSnapshot } from "../../lib/pageSnapshot";
import { presentationRect, type StudioPresentation } from "../../lib/presentation";
import type { PurchaseSheet as OpenedSheet, PurchaseSheetStore } from "../../lib/purchaseSheet";

const SWAP_DELAY_MS = 250;

export const DevicePlaceholder = ({
  width,
  height,
  children,
}: React.PropsWithChildren<{
  width: number;
  height: number;
}>) => (
  <div
    className="flex flex-none items-center justify-center overflow-hidden rounded-sm bg-background p-6 text-center text-sm text-fg-secondary outline outline-foreground/20"
    data-testid="device-placeholder"
    style={{ width, height }}
  >
    {children}
  </div>
);

const HOME_INDICATOR_INSET = 34;

export const SHEET_CLOSE_MS = 590;

export const SWITCH_MS = 680;

const ALERT_CLOSE_MS = 200;

const reducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const ignore = () => {};

const OpenSheet = ({
  store,
  theme,
  bottomInset,
  cornerRadius,
  statusBar,
}: {
  store: PurchaseSheetStore;
  theme: "light" | "dark";
  bottomInset: number;
  cornerRadius: number | undefined;
  statusBar: number;
}) => {
  const sheet = React.useSyncExternalStore(store.subscribe, store.getSnapshot);
  const last = React.useRef(sheet);
  if (sheet !== undefined) last.current = sheet;
  const [gone, setGone] = React.useState<number | undefined>(undefined);
  React.useEffect(() => {
    const closed = last.current;
    if (sheet !== undefined || closed === undefined) return;
    const timer = setTimeout(() => setGone(closed.id), reducedMotion() ? 0 : SHEET_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [sheet]);
  const visible = sheet ?? (last.current?.id === gone ? undefined : last.current);
  if (visible === undefined) return null;
  if (visible.kind === "hosted") {
    return (
      <HostedCheckout
        key={visible.id}
        sheet={visible}
        onSettle={sheet === undefined ? ignore : store.settle}
        closing={sheet === undefined}
        statusBar={statusBar}
        screenRadius={cornerRadius ?? 0}
        {...(visible.appName === undefined ? {} : { appName: visible.appName })}
      />
    );
  }
  return (
    <PurchaseSheet
      key={visible.id}
      sheet={visible}
      onSettle={sheet === undefined ? ignore : store.settle}
      closing={sheet === undefined}
      theme={theme}
      bottomInset={bottomInset}
      {...(cornerRadius === undefined ? {} : { cornerRadius })}
    />
  );
};

const NO_STORE = () => () => {};
const NOTHING = () => undefined;

const usePurchased = (store: PurchaseSheetStore | undefined) =>
  React.useSyncExternalStore(store?.subscribe ?? NO_STORE, store?.getPurchased ?? NOTHING);

const afterSwitch = (purchase: OpenedSheet): boolean =>
  purchase.kind === "hosted" || purchase.teleported === true;

const Purchased = ({ store, theme }: { store: PurchaseSheetStore; theme: "light" | "dark" }) => {
  const purchased = usePurchased(store);
  const last = React.useRef(purchased);
  if (purchased !== undefined) last.current = purchased;
  const [gone, setGone] = React.useState<number | undefined>(undefined);
  React.useEffect(() => {
    const left = last.current;
    if (purchased !== undefined || left === undefined) return;
    const timer = setTimeout(() => setGone(left.id), reducedMotion() ? 0 : ALERT_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [purchased]);
  const [backInApp, setBackInApp] = React.useState<number | undefined>(undefined);
  React.useEffect(() => {
    if (purchased === undefined || !afterSwitch(purchased)) return;
    const id = purchased.id;
    const timer = setTimeout(() => setBackInApp(id), reducedMotion() ? 0 : SWITCH_MS);
    return () => clearTimeout(timer);
  }, [purchased]);
  const visible = purchased ?? (last.current?.id === gone ? undefined : last.current);
  if (visible === undefined) return null;
  if (afterSwitch(visible) && backInApp !== visible.id) return null;
  return (
    <PurchasedAlert
      key={visible.id}
      purchase={visible}
      theme={theme}
      closing={purchased === undefined}
      onOk={store.acknowledge}
    />
  );
};

const usePrompt = (store: PurchaseSheetStore) =>
  React.useSyncExternalStore(store.subscribe, store.getPrompt);

const AskToOpenApp = ({
  store,
  theme,
  top,
  bottom,
  onOpen,
  onCancel,
}: {
  store: PurchaseSheetStore;
  theme: "light" | "dark";
  top: number;
  bottom: number;
  onOpen: () => void;
  onCancel: () => void;
}) => {
  const prompt = usePrompt(store);
  if (prompt === undefined) return null;
  return (
    <OpenAppPrompt
      key={prompt.id}
      theme={theme}
      top={top}
      bottom={bottom}
      {...(prompt.appName === undefined ? {} : { appName: prompt.appName })}
      onOpen={() => {
        store.answerPrompt();
        onOpen();
      }}
      onCancel={() => {
        store.answerPrompt();
        onCancel();
      }}
    />
  );
};

type AppSwitch = {
  layout: BrowserLayout | undefined;
  arriving: boolean;
  back: boolean;
  leaving: { id: number; screen: HTMLElement } | undefined;
  cover: { id: number; screen: HTMLElement } | undefined;
};

const layoutKeyOf = (browser: BrowserLayout | undefined): string =>
  browser === undefined
    ? "app"
    : `${browser.kind}:${browser.top}:${browser.bottom}:${browser.statusBar}:${browser.right}`;

const SWITCH_CLASSES = ["sw-switch-away", "sw-switch-arrive", "sw-switch-back"];

export const freezeScreen = (
  screen: HTMLElement,
  live: HTMLIFrameElement | undefined,
  page: PageSnapshot | undefined,
): HTMLElement => {
  const copy = screen.cloneNode(true) as HTMLElement;
  copy.classList.remove(...SWITCH_CLASSES);
  copy.removeAttribute("data-testid");
  const originals = Array.from(screen.querySelectorAll("iframe"));
  Array.from(copy.querySelectorAll("iframe")).forEach((frame, index) => {
    if (page === undefined || originals[index] !== live) {
      frame.remove();
      return;
    }
    const still = document.createElement("iframe");
    for (const { name, value } of Array.from(frame.attributes)) {
      if (name !== "src" && name !== "title") still.setAttribute(name, value);
    }
    still.setAttribute("sandbox", "allow-same-origin");
    still.setAttribute("aria-hidden", "true");
    still.tabIndex = -1;
    still.dataset.testid = "frozen-page";
    still.srcdoc = page.html;
    still.addEventListener("load", () => {
      const scrolling = still.contentDocument?.scrollingElement;
      if (scrolling) scrolling.scrollTop = page.scrollTop;
    });
    frame.replaceWith(still);
  });
  return copy;
};

export const useAppSwitch = (
  browser: BrowserLayout | undefined,
  width: number,
  height: number,
  freeze: (leavingBrowser: boolean) => HTMLElement | undefined = () => undefined,
): AppSwitch => {
  const [state, setState] = React.useState<AppSwitch>({
    layout: browser,
    arriving: false,
    back: false,
    leaving: undefined,
    cover: undefined,
  });
  const appCopy = React.useRef<HTMLElement | undefined>(undefined);
  const latest = React.useRef(browser);
  latest.current = browser;
  const freezer = React.useRef(freeze);
  freezer.current = freeze;
  const layoutKey = layoutKeyOf(browser);
  const sizeKey = `${width}x${height}`;
  const previous = React.useRef({ layoutKey, sizeKey });
  const switches = React.useRef(0);
  React.useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { layoutKey, sizeKey };
    if (before.layoutKey === layoutKey) return;
    const next = latest.current;
    const settled: AppSwitch = {
      layout: next,
      arriving: false,
      back: false,
      leaving: undefined,
      cover: undefined,
    };
    const crossing = (before.layoutKey === "app") !== (layoutKey === "app");
    if (!crossing || before.sizeKey !== sizeKey || reducedMotion()) {
      setState(settled);
      return;
    }
    switches.current += 1;
    const back = next === undefined;
    const id = switches.current;
    const screen = freezer.current(back);
    const app = back ? appCopy.current : undefined;
    appCopy.current = back ? undefined : screen;
    setState({
      layout: next,
      arriving: true,
      back,
      leaving: screen === undefined ? undefined : { id, screen },
      cover: app === undefined ? undefined : { id, screen: app },
    });
    const timer = setTimeout(() => setState(settled), SWITCH_MS);
    return () => {
      clearTimeout(timer);
      setState({ ...settled, layout: latest.current });
    };
  }, [layoutKey, sizeKey]);
  return state;
};

type Movable = HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };

export const placeScreen = (holder: HTMLElement | null, screen: HTMLElement): void => {
  if (!holder) return;
  const target = holder as Movable;
  if (typeof target.moveBefore === "function" && screen.isConnected) {
    for (const child of Array.from(holder.childNodes)) if (child !== screen) child.remove();
    if (screen.parentNode !== holder) target.moveBefore(screen, null);
    return;
  }
  holder.replaceChildren(screen);
};

const FrozenScreen = ({
  screen,
  back,
  radius,
  arriving = false,
}: {
  screen: HTMLElement;
  back: boolean;
  radius: number;
  arriving?: boolean;
}) => {
  const holder = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    placeScreen(holder.current, screen);
  }, [screen]);
  return (
    <div
      ref={holder}
      className={`pointer-events-none absolute inset-0 ${arriving ? "sw-switch-arrive" : "sw-switch-away"} ${back ? "sw-switch-back" : ""}`}
      data-testid={arriving ? "returning-app" : "leaving-screen"}
      inert
      style={{ "--sw-switch-radius": `${radius}px` } as React.CSSProperties}
    />
  );
};

const TRANSPARENT = new Set(["", "transparent", "rgba(0, 0, 0, 0)"]);

export const pageColorOf = (frame: HTMLIFrameElement | null | undefined): string | undefined => {
  try {
    const doc = frame?.contentDocument;
    const view = doc?.defaultView;
    if (!doc || !view) return undefined;
    for (const element of [doc.body, doc.documentElement]) {
      if (!element) continue;
      const color = view.getComputedStyle(element).backgroundColor;
      if (!TRANSPARENT.has(color)) return color;
    }
    return undefined;
  } catch {
    return undefined;
  }
};

const PAGE_COLOR_MS = 400;

const liveFrameOf = (page: HTMLElement | null): HTMLIFrameElement | undefined => {
  const frames = page?.querySelectorAll("iframe");
  return frames?.[frames.length - 1];
};

const HOLD_MS = 1500;

const animating = (frame: HTMLIFrameElement | undefined): boolean => {
  try {
    return (frame?.contentDocument?.getAnimations?.() ?? []).some(
      (animation) => animation.playState === "running",
    );
  } catch {
    return false;
  }
};

const usePageWatch = (
  page: React.RefObject<HTMLDivElement | null>,
  active: boolean,
  snapshot: React.MutableRefObject<PageSnapshot | undefined>,
  onHold: () => void = () => {},
): { color: string | undefined; hold: () => void; held: () => boolean } => {
  const [color, setColor] = React.useState<string | undefined>(undefined);
  const heldUntil = React.useRef(0);
  const held = React.useCallback(() => Date.now() < heldUntil.current, []);
  const holdHandler = React.useRef(onHold);
  holdHandler.current = onHold;
  const hold = React.useCallback(() => {
    snapshot.current = snapshotPage(liveFrameOf(page.current)) ?? snapshot.current;
    heldUntil.current = Date.now() + HOLD_MS;
    holdHandler.current();
  }, [page, snapshot]);
  React.useEffect(() => {
    const holder = page.current;
    if (!holder) return;
    const watch = (frame: HTMLIFrameElement) => {
      try {
        frame.contentWindow?.addEventListener("pointerdown", hold, true);
      } catch {
        return;
      }
    };
    for (const frame of holder.querySelectorAll("iframe")) watch(frame);
    const loaded = (event: Event) => {
      if (event.target instanceof HTMLIFrameElement) watch(event.target);
    };
    holder.addEventListener("load", loaded, true);
    return () => holder.removeEventListener("load", loaded, true);
  }, [page, hold]);
  React.useEffect(() => {
    if (!active) return;
    const sample = () => {
      const frame = liveFrameOf(page.current);
      setColor(pageColorOf(frame));
      if (held() || animating(frame)) return;
      snapshot.current = snapshotPage(frame);
    };
    sample();
    const timer = setInterval(sample, PAGE_COLOR_MS);
    return () => clearInterval(timer);
  }, [page, active, snapshot, held]);
  return { color: active ? color : undefined, hold, held };
};

type Frame = {
  src: string;
  generation: number;
  ready: boolean;
};

export const DeviceFrame = ({
  width,
  height,
  title,
  src,
  hostState,
  delegate,
  reloadKey = 0,
  chrome,
  presentation,
  landscape = false,
  theme = "light",
  browser,
  sheets,
  backTo,
}: {
  width: number;
  height: number;
  title: string;
  src: string;
  hostState: HostState;
  delegate: HostDelegate;
  reloadKey?: number;
  chrome?: DeviceChromeSpec;
  presentation?: StudioPresentation;
  landscape?: boolean;
  theme?: "light" | "dark";
  browser?: BrowserLayout;
  sheets?: PurchaseSheetStore;
  backTo?: string;
}) => {
  const pageRef = React.useRef<HTMLDivElement>(null);
  const screenRef = React.useRef<HTMLDivElement>(null);
  const lastPage = React.useRef<PageSnapshot | undefined>(undefined);
  const stagingRef = React.useRef<HTMLDivElement>(null);
  const staged = React.useRef<{ screen: HTMLElement; at: number; inBrowser: boolean } | undefined>(
    undefined,
  );
  const [inBrowser, setInBrowser] = React.useState(browser !== undefined);
  const inBrowserNow = React.useRef(inBrowser);
  inBrowserNow.current = inBrowser;
  const stage = React.useCallback(() => {
    const screen = screenRef.current;
    const staging = stagingRef.current;
    if (!screen || !staging) return;
    const copy = freezeScreen(screen, liveFrameOf(pageRef.current), lastPage.current);
    staging.replaceChildren(copy);
    staged.current = { screen: copy, at: Date.now(), inBrowser: inBrowserNow.current };
  }, []);
  const { color, hold, held } = usePageWatch(pageRef, inBrowser, lastPage, stage);
  const freshStage = () => {
    const ready = staged.current;
    return ready !== undefined && Date.now() - ready.at < HOLD_MS ? ready : undefined;
  };
  React.useEffect(
    () =>
      sheets?.watchPlace((place) => {
        const ready = freshStage();
        const staging = stagingRef.current;
        if (!ready || !staging || ready.inBrowser === (place.where === "browser")) return;
        if (reducedMotion()) return;
        staging.style.visibility = "visible";
        setTimeout(() => {
          staging.style.visibility = "";
        }, SWITCH_MS);
      }),
    [sheets],
  );
  const shownBrowser = useAppSwitch(browser, width, height, (leavingBrowser) => {
    const ready = staged.current;
    staged.current = undefined;
    if (stagingRef.current) stagingRef.current.style.visibility = "";
    if (
      ready !== undefined &&
      ready.inBrowser === leavingBrowser &&
      Date.now() - ready.at < HOLD_MS
    )
      return ready.screen;
    const screen = screenRef.current;
    if (!screen) return undefined;
    const live = liveFrameOf(pageRef.current);
    return freezeScreen(
      screen,
      live,
      leavingBrowser || held() ? lastPage.current : snapshotPage(live),
    );
  });
  const current = React.useSyncExternalStore(
    sheets?.subscribe ?? NO_STORE,
    sheets?.getSnapshot ?? NOTHING,
  );
  const hostedOpen = current?.kind === "hosted";
  const [hostedBack, setHostedBack] = React.useState(false);
  const wasHosted = React.useRef(false);
  React.useEffect(() => {
    const was = wasHosted.current;
    wasHosted.current = hostedOpen;
    if (!was || hostedOpen) return;
    setHostedBack(true);
    const timer = setTimeout(() => setHostedBack(false), reducedMotion() ? 0 : SWITCH_MS);
    return () => clearTimeout(timer);
  }, [hostedOpen]);
  const generation = React.useRef(0);
  const [frames, setFrames] = React.useState<Frame[]>([{ src, generation: 0, ready: true }]);

  const mounted = React.useRef(false);
  React.useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    generation.current += 1;
    const next: Frame = { src, generation: generation.current, ready: false };
    setFrames((existing) => [...existing.filter((frame) => frame.ready).slice(-1), next]);
  }, [src, reloadKey]);

  const commit = (committed: number) => {
    window.setTimeout(() => {
      setFrames((existing) => {
        if (!existing.some((frame) => frame.generation === committed)) return existing;
        return existing
          .map((frame) => (frame.generation === committed ? { ...frame, ready: true } : frame))
          .filter((frame) => frame.generation >= committed);
      });
    }, SWAP_DELAY_MS);
  };

  const visible = frames.findLast((frame) => frame.ready);
  const [backs, setBacks] = React.useState(0);

  const layout = shownBrowser.layout;
  const pageColor = layout === undefined ? undefined : color;
  React.useEffect(() => setInBrowser(layout !== undefined), [layout]);
  const sheet = layout ? undefined : presentationRect(presentation, { width, height });
  const navigationBar = landscape || layout ? 0 : (chrome?.navigationBarHeight ?? 0);
  const page = sheet ?? {
    x: 0,
    y: layout?.top ?? 0,
    width,
    height: height - navigationBar - (layout ? layout.top + layout.bottom : 0),
    radius: { top: 0, bottom: 0 },
  };
  const dark = theme === "dark";
  const switchRadius = chrome?.radius ?? 0;
  const crumb = hostedOpen
    ? (current.appName ?? "Your App")
    : (layout !== undefined && !shownBrowser.arriving) ||
        (shownBrowser.arriving && shownBrowser.back)
      ? backTo
      : undefined;
  const radius = chrome?.duo
    ? duoLayout(chrome.duo, landscape)
        .corners.map((corner) => `${corner}px`)
        .join(" ")
    : (chrome?.radius ?? 3);

  return (
    <div
      className="relative flex-none overflow-hidden bg-background outline outline-foreground/20"
      data-testid="device-frame"
      data-browser={layout ? layout.kind : undefined}
      data-switch={shownBrowser.arriving || hostedBack ? "arrive" : hostedOpen ? "away" : undefined}
      onPointerDownCapture={hold}
      style={{
        width,
        height,
        borderRadius: radius,
        background: "#000000",
      }}
    >
      <div
        className={`absolute inset-0 overflow-hidden bg-background ${
          hostedOpen
            ? "sw-switch-away"
            : hostedBack
              ? "sw-switch-arrive sw-switch-back"
              : shownBrowser.arriving
                ? `sw-switch-arrive ${shownBrowser.back ? "sw-switch-back" : ""}`
                : ""
        }`}
        ref={screenRef}
        data-testid="device-screen"
        style={
          {
            background: layout ? (pageColor ?? (dark ? "#000000" : "#ffffff")) : undefined,
            "--sw-switch-radius": `${switchRadius}px`,
          } as React.CSSProperties
        }
      >
        {sheet && (
          <div
            className="absolute inset-0"
            data-testid="presentation-backdrop"
            style={{
              background: dark
                ? "repeating-linear-gradient(-45deg, #1c1f26 0 7px, #171a20 7px 20px)"
                : "repeating-linear-gradient(-45deg, #e3e3e3 0 7px, #ededed 7px 20px)",
            }}
          >
            {sheet.underlay && (
              <div
                className="absolute left-1/2 -translate-x-1/2"
                style={{
                  top: sheet.y - 12,
                  width: Math.round(width * 0.92),
                  height: 30,
                  borderRadius: "20px 20px 0 0",
                  background: dark ? "rgba(255,255,255,0.2)" : "rgba(0,0,0,0.3)",
                }}
              />
            )}
          </div>
        )}
        <div
          ref={pageRef}
          className="absolute overflow-hidden"
          data-testid="presentation-page"
          style={{
            left: page.x,
            top: page.y,
            width: page.width,
            height: page.height,
            borderRadius: `${page.radius.top}px ${page.radius.top}px ${page.radius.bottom}px ${page.radius.bottom}px`,
            boxShadow: sheet ? "0 0 40px rgba(0,0,0,0.25)" : undefined,
          }}
        >
          {frames.map((frame) => (
            <HostedIframe
              key={frame.generation}
              hostState={hostState}
              delegate={delegate}
              className={`absolute inset-0 border-0 bg-white transition-opacity duration-hover ${
                frame === visible ? "opacity-100" : "opacity-0"
              }`}
              title={title}
              src={frame.src}
              backs={backs}
              width={page.width}
              height={page.height}
              onLoad={() => {
                if (!frame.ready) commit(frame.generation);
              }}
            />
          ))}
        </div>
        {navigationBar > 0 && !sheet && (
          <div
            className="absolute inset-x-0 bottom-0"
            data-testid="navigation-bar"
            style={{ height: navigationBar, background: dark ? "#000000" : "#ffffff" }}
          />
        )}
        {layout && (
          <BrowserChrome
            kind={layout.kind}
            top={layout.top}
            statusBar={layout.statusBar}
            right={layout.right}
            theme={theme}
          />
        )}
      </div>
      {shownBrowser.cover !== undefined && (
        <FrozenScreen
          key={`cover-${shownBrowser.cover.id}`}
          screen={shownBrowser.cover.screen}
          back={shownBrowser.back}
          radius={switchRadius}
          arriving
        />
      )}
      {shownBrowser.leaving !== undefined && (
        <FrozenScreen
          key={shownBrowser.leaving.id}
          screen={shownBrowser.leaving.screen}
          back={shownBrowser.back}
          radius={switchRadius}
        />
      )}
      <div
        ref={stagingRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute inset-0"
        data-testid="staged-screen"
        inert
      />
      {sheets && (
        <OpenSheet
          store={sheets}
          theme={theme}
          cornerRadius={chrome?.radius}
          statusBar={chrome?.statusBarHeight ?? 0}
          bottomInset={
            navigationBar > 0 ? navigationBar : chrome?.homeIndicator ? HOME_INDICATOR_INSET : 0
          }
        />
      )}
      {sheets && <Purchased store={sheets} theme={theme} />}
      {sheets && layout && (
        <AskToOpenApp
          store={sheets}
          theme={theme}
          top={layout.top}
          bottom={layout.bottom}
          onOpen={() => {
            hold();
            setBacks((count) => count + 1);
          }}
          onCancel={() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            liveFrameOf(pageRef.current)?.contentWindow?.focus();
          }}
        />
      )}
      {chrome && (
        <div className="pointer-events-none absolute inset-0" style={{ width, height, zIndex: 2 }}>
          <DeviceChrome
            spec={chrome}
            width={width}
            height={height}
            landscape={landscape}
            theme={hostedOpen ? "light" : theme}
            {...(crumb === undefined ? {} : { backTo: crumb })}
            {...(!hostedOpen && layout !== undefined && crumb !== undefined
              ? {
                  onBack: () => {
                    hold();
                    setBacks((count) => count + 1);
                  },
                }
              : {})}
          />
        </div>
      )}
    </div>
  );
};
