import * as React from "react";
import type { HostDelegate, HostState } from "@superwall/host";
import { BrowserChrome } from "./BrowserChrome";
import { DeviceChrome, duoLayout } from "./DeviceChrome";
import { HostedIframe } from "./HostedIframe";
import { HostedCheckout } from "../sheets/HostedCheckout";
import { PurchasedAlert } from "../sheets/PurchasedAlert";
import { SAFARI_LOAD_MS, SafariScreen, useLoaded } from "./SafariBar";
import { PurchaseSheet } from "../sheets/PurchaseSheet";
import type { BrowserLayout, DeviceChromeSpec } from "../../lib/devices";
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

const GHOST_MS = SWITCH_MS + SAFARI_LOAD_MS;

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

type AppSwitch = {
  layout: BrowserLayout | undefined;
  motion: "away" | "arrive" | undefined;
  ghost: { id: number; leaving: boolean } | undefined;
};

const layoutKeyOf = (browser: BrowserLayout | undefined): string =>
  browser === undefined
    ? "app"
    : `${browser.kind}:${browser.top}:${browser.bottom}:${browser.statusBar}:${browser.right}`;

export const useAppSwitch = (
  browser: BrowserLayout | undefined,
  width: number,
  height: number,
): AppSwitch => {
  const [state, setState] = React.useState<AppSwitch>({
    layout: browser,
    motion: undefined,
    ghost: undefined,
  });
  const latest = React.useRef(browser);
  latest.current = browser;
  const layoutKey = layoutKeyOf(browser);
  const sizeKey = `${width}x${height}`;
  const previous = React.useRef({ layoutKey, sizeKey });
  const switches = React.useRef(0);
  React.useEffect(() => {
    const before = previous.current;
    previous.current = { layoutKey, sizeKey };
    if (before.layoutKey === layoutKey) return;
    const next = latest.current;
    const crossing = (before.layoutKey === "app") !== (layoutKey === "app");
    if (!crossing || before.sizeKey !== sizeKey || reducedMotion()) {
      setState({ layout: next, motion: undefined, ghost: undefined });
      return;
    }
    switches.current += 1;
    const id = switches.current;
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (next !== undefined) {
      setState((now) => ({ ...now, motion: "away", ghost: { id, leaving: false } }));
      timers.push(
        setTimeout(
          () => setState((now) => ({ ...now, layout: next, motion: undefined })),
          SWITCH_MS,
        ),
        setTimeout(() => setState((now) => ({ ...now, ghost: undefined })), GHOST_MS),
      );
    } else {
      setState({ layout: undefined, motion: "arrive", ghost: { id, leaving: true } });
      timers.push(
        setTimeout(
          () => setState({ layout: undefined, motion: undefined, ghost: undefined }),
          SWITCH_MS,
        ),
      );
    }
    return () => {
      for (const timer of timers) clearTimeout(timer);
      setState({ layout: latest.current, motion: undefined, ghost: undefined });
    };
  }, [layoutKey, sizeKey]);
  return state;
};

const DrawnSafari = ({
  theme,
  radius,
  leaving,
}: {
  theme: "light" | "dark";
  radius: number;
  leaving: boolean;
}) => {
  const loaded = useLoaded(SAFARI_LOAD_MS);
  return (
    <div
      className={`pointer-events-none absolute inset-0 ${leaving ? "sw-switch-away sw-switch-back" : "sw-switch-arrive"}`}
      data-testid={leaving ? "leaving-safari" : "arriving-safari"}
      style={{ "--sw-switch-radius": `${radius}px` } as React.CSSProperties}
    >
      <SafariScreen
        loaded={leaving || loaded}
        theme={theme}
        page={theme === "dark" ? "#000000" : "#ffffff"}
      />
      {leaving && (
        <div
          className="absolute inset-0"
          style={{ background: theme === "dark" ? "#000000" : "#ffffff", zIndex: -1 }}
        />
      )}
    </div>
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

const usePageColor = (
  page: React.RefObject<HTMLDivElement | null>,
  active: boolean,
): string | undefined => {
  const [color, setColor] = React.useState<string | undefined>(undefined);
  React.useEffect(() => {
    if (!active) return;
    const sample = () => {
      const frames = page.current?.querySelectorAll("iframe");
      setColor(pageColorOf(frames?.[frames.length - 1]));
    };
    sample();
    const timer = setInterval(sample, PAGE_COLOR_MS);
    return () => clearInterval(timer);
  }, [page, active]);
  return active ? color : undefined;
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
  const shownBrowser = useAppSwitch(browser, width, height);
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
  const pageRef = React.useRef<HTMLDivElement>(null);
  const pageColor = usePageColor(pageRef, layout !== undefined);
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
    : layout !== undefined || shownBrowser.ghost?.leaving === true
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
      data-switch={shownBrowser.motion ?? (hostedOpen ? "away" : hostedBack ? "arrive" : undefined)}
      style={{
        width,
        height,
        borderRadius: radius,
        background: "#000000",
      }}
    >
      <div
        className={`absolute inset-0 overflow-hidden bg-background ${
          shownBrowser.motion === "away" || hostedOpen
            ? "sw-switch-away"
            : shownBrowser.motion === "arrive" || hostedBack
              ? "sw-switch-arrive sw-switch-back"
              : ""
        }`}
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
      {shownBrowser.ghost !== undefined && (
        <DrawnSafari
          key={shownBrowser.ghost.id}
          theme={theme}
          radius={switchRadius}
          leaving={shownBrowser.ghost.leaving}
        />
      )}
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
              ? { onBack: () => setBacks((count) => count + 1) }
              : {})}
          />
        </div>
      )}
    </div>
  );
};
