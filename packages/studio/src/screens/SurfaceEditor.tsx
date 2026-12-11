import * as React from "react";
import {
  hasIntroductoryOffer,
  type HostDelegate,
  type HostState,
  type HostVariables,
} from "@superwall/host";
import { ActionMenu, type ActionProgress } from "../components/menus/ActionMenu";
import { CompareMenu, type CompareOption } from "../components/menus/CompareMenu";
import { ProductsMenu } from "../components/menus/ProductsMenu";
import {
  Canvas,
  useCanvasScale,
  type CanvasHandle,
  type CanvasZoom,
} from "../components/preview/Canvas";
import { DeviceFrame, DevicePlaceholder } from "../components/preview/DeviceFrame";
import { type FrameSize, ResizeHandles } from "../components/preview/ResizeHandles";
import { MissingProducts } from "../components/panels/MissingProducts";
import { PaywallToasts, useStudioDelegate } from "../components/PaywallToasts";
import { simulatedPaymentDomains, type PaymentDomainSetting } from "../lib/paymentDomains";
import { DownloadScreenshot } from "../components/DownloadScreenshot";
import { PreviewOnDevice } from "../components/PreviewOnDevice";
import { Segmented, Select, Switch } from "../components/controls";
import {
  AlertTriangleIcon,
  ExternalIcon,
  MinusIcon,
  MoonIcon,
  PlusIcon,
  RotateDeviceIcon,
  RotateIcon,
  SlidersIcon,
  SunIcon,
} from "../components/icons";
import { Tooltip } from "../components/Tooltip";
import { SidePanel } from "../components/panels/SidePanel";
import { Toolbar, ToolbarDivider, ToolbarGroup } from "../components/chrome/Toolbar";
import { TopBar } from "../components/chrome/TopBar";
import { UpdateBanner } from "../components/UpdateBanner";
import {
  VariablesPanel,
  type VariableGroups,
  type VariableRow,
} from "../components/panels/VariablesPanel";
import {
  browserLayoutFor,
  chromeFor,
  DEFAULT_DEVICE_ID,
  deviceById,
  deviceVariablesFor,
  previewsAsWeb,
  notificationScreenFor,
  webViewportFor,
  RESPONSIVE_DEFAULT,
  RESPONSIVE_ID,
  STUDIO_DEVICES,
  type BrowserLayout,
  type DeviceChromeSpec,
} from "../lib/devices";
import { applePayOn, hostStateFor, previewDevice, studioDefaults } from "../lib/host";
import { percent } from "../lib/canvas";
import { hostedUrl, originalUrl, surfacePath } from "../lib/preview";
import { latestVersion, liveVersion } from "../lib/promotion";
import { ACTION_STEPS, type StudioActionStep, type StudioStepState } from "../lib/steps";
import {
  hasOriginal,
  isScreenOrigin,
  SCREEN_FRAMEWORK_LABEL,
  type CompareTarget,
  type Samples,
  type ReturnLink,
  type StudioActionName,
  type StudioPresentation,
  type StudioSource,
  type StudioStatus,
  type StudioSurface,
  type StudioVersion,
} from "../lib/surfaces";
import { usePurchaseSheets, type PurchaseSheetStore } from "../lib/purchaseSheet";
import { usePreviewPlace, type PreviewPlace } from "../lib/teleport";
import { timeAgo } from "../lib/time";
import { type VariableOverrides } from "../lib/variables";

const APPLE_PAY_PATH = "device.isApplePayAvailable";

const initialDeviceId = (): string => {
  const asked = new URLSearchParams(window.location.search).get("device");
  if (asked === RESPONSIVE_ID) return asked;
  return asked !== null && STUDIO_DEVICES.some((device) => device.id === asked)
    ? asked
    : DEFAULT_DEVICE_ID;
};
const APPLE_PAY_HINT =
  "Simulates Apple Pay for useApplePay() and the pay sheets. On by default on iOS.";

const RETURN_LINK_PATH = "app.returnLink";

const RETURN_LINK_OPTIONS = [
  { value: "universal", label: "Universal link" },
  { value: "scheme", label: "URL scheme only" },
  { value: "none", label: "None" },
] as const;

const RETURN_LINK_HINT =
  "How Safari opens your app after a teleport. A universal link opens it at once, a URL scheme asks “Open in App?” first, and with neither the shopper can’t get back. Starts on a universal link; a toast says when your app’s settings can’t do that.";

const PAYMENT_DOMAINS_PATH = "app.paymentDomains";

const PAYMENT_DOMAIN_OPTIONS = [
  { value: "app", label: "From your app" },
  { value: "ready", label: "Set up" },
  { value: "missing", label: "Not set up" },
  { value: "no_keys", label: "No Stripe keys" },
  { value: "unchecked", label: "Couldn’t check" },
] as const;

const PAYMENT_DOMAINS_HINT =
  "What Stripe says about your app’s payment domains. Stripe purchases warn when they aren’t set up.";

const isPaymentDomainSetting = (value: unknown): value is PaymentDomainSetting =>
  PAYMENT_DOMAIN_OPTIONS.some((option) => option.value === value);

const isReturnLink = (value: unknown): value is ReturnLink =>
  RETURN_LINK_OPTIONS.some((option) => option.value === value);

export const withReturnLink = (src: string, link: ReturnLink): string => {
  if (link === "universal") return src;
  const url = new URL(src, "http://studio.invalid");
  url.searchParams.set("sw_return_link", link);
  return url.origin === "http://studio.invalid"
    ? `${url.pathname}${url.search}${url.hash}`
    : url.toString();
};

const STEPPER =
  "flex w-8 items-center justify-center outline-none transition-colors duration-hover hover:bg-accent focus-visible:bg-accent hover:[&>svg]:filter-none focus-visible:[&>svg]:filter-none";

const clampSize = (value: number, fallback: number): number =>
  Number.isFinite(value) ? Math.min(3000, Math.max(200, Math.round(value))) : fallback;

const SizeInput = ({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: number;
  onCommit: (value: number) => void;
}) => {
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const next = clampSize(Number(draft), value);
    setDraft(String(next));
    onCommit(next);
  };

  return (
    <input
      className="sw-input w-16 text-center tabular-nums"
      type="number"
      aria-label={label}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") (event.target as HTMLInputElement).blur();
      }}
    />
  );
};

const StagePane = ({
  label,
  width,
  height,
  title,
  src,
  image,
  hostState,
  delegate,
  reloadKey,
  empty,
  chrome,
  presentation,
  landscape,
  theme,
  onResize,
  canvas,
  browser,
  sheets,
  backTo,
}: {
  label?: string;
  width: number;
  height: number;
  title: string;
  src?: string;
  image?: string;
  hostState: HostState;
  delegate: HostDelegate;
  reloadKey: number;
  empty?: string;
  chrome?: DeviceChromeSpec;
  presentation?: StudioPresentation;
  landscape?: boolean;
  theme?: "light" | "dark";
  onResize?: (next: FrameSize) => void;
  canvas?: React.RefObject<CanvasHandle | null>;
  browser?: BrowserLayout;
  sheets?: PurchaseSheetStore;
  backTo?: string;
}) => {
  const scale = useCanvasScale();
  const [broken, setBroken] = React.useState(false);
  React.useEffect(() => setBroken(false), [image]);
  return (
    <div className="flex flex-none flex-col gap-2">
      {label && (
        <span
          className="origin-bottom-left text-xs whitespace-nowrap text-fg-tertiary"
          style={{ transform: `scale(${1 / scale})` }}
        >
          {label}
        </span>
      )}
      <div className="relative">
        {image && !broken ? (
          <div
            className="flex flex-none items-center justify-center overflow-hidden bg-black"
            style={{ width, height }}
          >
            <img
              src={image}
              alt={title}
              title={title}
              className="max-h-full max-w-full object-contain"
              draggable={false}
              onError={() => setBroken(true)}
            />
          </div>
        ) : src ? (
          <DeviceFrame
            width={width}
            height={height}
            title={title}
            src={src}
            hostState={hostState}
            delegate={delegate}
            reloadKey={reloadKey}
            chrome={chrome}
            presentation={presentation}
            landscape={landscape}
            theme={theme}
            browser={browser}
            sheets={sheets}
            backTo={backTo}
          />
        ) : (
          <DevicePlaceholder width={width} height={height}>
            {empty ?? "Nothing live yet — publish to compare against production."}
          </DevicePlaceholder>
        )}
        {onResize && (
          <ResizeHandles
            size={{ width, height }}
            scale={scale}
            clamp={clampSize}
            onResize={onResize}
            onDragStart={() => canvas?.current?.hold()}
            onShift={(dx, dy) => canvas?.current?.pan(dx, dy)}
          />
        )}
      </div>
    </div>
  );
};

const CanvasFooter = ({ children }: React.PropsWithChildren) => {
  const scale = useCanvasScale();
  return (
    <div
      className="w-fit origin-top self-center"
      style={{ transform: `scale(${1 / scale})` }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
};

const compareKeyOf = (target: CompareTarget | undefined): string => {
  if (target === undefined) return "";
  if (target.type === "version") return `version:${target.version}`;
  if (target.type === "origin") return "origin";
  return `surface:${target.surface.kind}/${target.surface.id}`;
};

const NO_SAMPLES: Samples = {};
const NO_WRITES: HostVariables = {};

const nameOf = (surface: StudioSurface): string => surface.label ?? `${surface.kind}/${surface.id}`;

export const SurfaceEditor = ({
  source,
  surface,
  samples: givenSamples = NO_SAMPLES,
  samplesPending: givenPending = false,
  actions,
}: {
  source: StudioSource;
  surface: StudioSurface;
  samples?: Samples;
  samplesPending?: boolean;
  actions?: React.ReactNode;
}) => {
  const [deviceId, setDeviceId] = React.useState(initialDeviceId);
  const [size, setSize] = React.useState(RESPONSIVE_DEFAULT);
  const [theme, setTheme] = React.useState<"light" | "dark">("light");
  const [locale, setLocale] = React.useState<string | undefined>(undefined);
  const [edited, setEdited] = React.useState<VariableOverrides>({});
  const writesKey = source.previewUrl(surface);
  const [writes, setWrites] = React.useState<{ surface: string; user: HostVariables }>();
  const written = writes?.surface === writesKey ? writes.user : NO_WRITES;
  const recordWrites = React.useCallback(
    (attributes: HostVariables) =>
      setWrites((current) => ({
        surface: writesKey,
        user: { ...(current?.surface === writesKey ? current.user : NO_WRITES), ...attributes },
      })),
    [writesKey],
  );
  const [panelOpen, setPanelOpen] = React.useState(false);
  const [compareWith, setCompareWith] = React.useState<CompareTarget | undefined>(() =>
    hasOriginal(surface) && new URLSearchParams(window.location.search).get("compare") === "origin"
      ? { type: "origin" }
      : undefined,
  );
  const [reloadKey, setReloadKey] = React.useState(0);
  const [landscape, setLandscape] = React.useState(false);
  const canvas = React.useRef<CanvasHandle>(null);
  const [zoom, setZoom] = React.useState<CanvasZoom>({ scale: 1, fitted: true });
  const [status, setStatus] = React.useState<StudioStatus>({});
  const [picked, setPicked] = React.useState<number | undefined>(undefined);
  const [progress, setProgress] = React.useState<ActionProgress | undefined>(undefined);
  const dismissTimer = React.useRef<number | undefined>(undefined);
  React.useEffect(() => () => window.clearTimeout(dismissTimer.current), []);

  const shipping = source.actions;
  const defaults = React.useMemo(studioDefaults, [surface]);

  const locales = surface.locales;

  React.useEffect(() => {
    if (!shipping) return;
    let cancelled = false;
    setPicked(undefined);
    shipping.status(surface).then((value) => {
      if (!cancelled) setStatus(value);
    });
    return () => {
      cancelled = true;
    };
  }, [shipping, surface]);

  const ship = async (action: StudioActionName) => {
    if (!shipping) return;
    window.clearTimeout(dismissTimer.current);
    setProgress({ action, steps: {} });

    const version = action === "promote" ? (surface.version ?? picked) : undefined;
    const result = await shipping.run(surface, { action, version }, (step, state) => {
      setProgress((current) =>
        current?.action === action
          ? {
              ...current,
              steps: { ...current.steps, [step]: state === "start" ? "active" : "done" },
            }
          : current,
      );
    });

    if (result.ok) {
      const steps = Object.fromEntries(
        ACTION_STEPS[action].map((step) => [step, "done"]),
      ) as Partial<Record<StudioActionStep, StudioStepState>>;
      setProgress({ action, steps });
      setPicked(undefined);
      setStatus(await shipping.status(surface));
      dismissTimer.current = window.setTimeout(() => setProgress(undefined), 1600);
    } else {
      setProgress((current) => {
        if (!current) return current;
        const steps = { ...current.steps };
        for (const step of ACTION_STEPS[action]) {
          if (steps[step] === "active") steps[step] = "failed";
        }
        return { ...current, steps, error: result.error };
      });
    }
  };

  const responsive = deviceId === RESPONSIVE_ID;
  const device = deviceById(deviceId);
  const web = previewsAsWeb(device, surface.platforms);
  const frameDevice = React.useMemo(
    () => deviceVariablesFor(device, web, landscape),
    [device, web, landscape],
  );
  const samplesPlatform = web
    ? "web"
    : responsive
      ? undefined
      : device.device?.platform.toLowerCase();
  const loadSamples = shipping?.samples;
  const samplesKey = `${surfacePath(surface)}?${samplesPlatform ?? ""}`;
  const [loaded, setLoaded] = React.useState<{ key: string; samples: Samples } | undefined>();
  React.useEffect(() => {
    if (!loadSamples) return;
    let cancelled = false;
    loadSamples(surface, samplesPlatform).then((value) => {
      if (!cancelled) setLoaded({ key: samplesKey, samples: value });
    });
    return () => {
      cancelled = true;
    };
  }, [loadSamples, surface, samplesPlatform, samplesKey]);
  const current = loaded?.key === samplesKey ? loaded.samples : undefined;
  const samples = loadSamples ? (current ?? NO_SAMPLES) : givenSamples;
  const samplesPending = loadSamples ? current === undefined : givenPending;
  const webBrowser =
    web && !responsive ? browserLayoutFor(device, { teleported: false, landscape }) : undefined;
  const upright = responsive
    ? size
    : web && webBrowser === undefined
      ? webViewportFor(device)
      : { width: device.width, height: device.height };
  const presentation = web ? undefined : surface.presentation;
  const reminderScreen = notificationScreenFor(device, web || responsive);
  const reminder = {
    platform: reminderScreen.platform,
    screenWidth: reminderScreen.width,
    app: source.app ?? { name: surface.project ?? source.title },
  };
  const sampledReturnLink: ReturnLink = "universal";
  const returnLink = isReturnLink(edited.app?.returnLink)
    ? edited.app.returnLink
    : sampledReturnLink;
  const paymentDomains = simulatedPaymentDomains(
    isPaymentDomainSetting(edited.app?.paymentDomains) ? edited.app.paymentDomains : "app",
    samples.paymentDomains,
  );
  const previewSrc = withReturnLink(source.previewUrl(surface), returnLink);
  const local = usePreviewPlace(`${previewSrc}#${reloadKey}`);
  const comparing = usePreviewPlace(`${previewSrc}|${compareKeyOf(compareWith)}#${reloadKey}`);
  const compareWeb =
    compareWith?.type === "surface" ? previewsAsWeb(device, compareWith.surface.platforms) : web;
  const sheetPlatform = device.device?.platform ?? "iOS";
  const appName = samples.appName ?? source.app?.name;
  const appIcon = samples.appIcon ?? source.app?.iconUrl;
  const applePayOff = !applePayOn(sheetPlatform, edited.device?.isApplePayAvailable);
  const localSheets = usePurchaseSheets(`${previewSrc}#${reloadKey}|${deviceId}`, local.tracker, {
    platform: sheetPlatform,
    web,
    applePayOff,
    ...(surface.checkout === undefined ? {} : { checkout: surface.checkout }),
    ...(appName === undefined ? {} : { appName }),
    ...(appIcon === undefined ? {} : { appIcon }),
    ...(paymentDomains === undefined ? {} : { paymentDomains }),
    ...(samples.returnLink === undefined ? {} : { appReturnLink: samples.returnLink }),
  });
  const compareCheckout =
    compareWith?.type === "surface" ? compareWith.surface.checkout : surface.checkout;
  const compareSheets = usePurchaseSheets(
    `${previewSrc}|${compareKeyOf(compareWith)}#${reloadKey}|${deviceId}`,
    comparing.tracker,
    {
      platform: sheetPlatform,
      web: compareWeb,
      applePayOff,
      ...(compareCheckout === undefined ? {} : { checkout: compareCheckout }),
      ...(appName === undefined ? {} : { appName }),
      ...(appIcon === undefined ? {} : { appIcon }),
      ...(paymentDomains === undefined ? {} : { paymentDomains }),
      ...(samples.returnLink === undefined ? {} : { appReturnLink: samples.returnLink }),
    },
  );
  const delegate = useStudioDelegate(reminder, local.tracker, localSheets, recordWrites);
  const compareDelegate = useStudioDelegate(
    reminder,
    comparing.tracker,
    compareSheets,
    recordWrites,
  );
  const browserFor = (place: PreviewPlace, paneWeb: boolean): BrowserLayout | undefined => {
    if (responsive) return undefined;
    if (paneWeb) return browserLayoutFor(device, { teleported: false, landscape });
    return place.where === "browser"
      ? browserLayoutFor(device, { teleported: true, landscape })
      : undefined;
  };
  const crumbName = appName ?? "Your App";
  const frame = landscape ? { width: upright.height, height: upright.width } : upright;
  const chooseDevice = (id: string) => {
    setDeviceId(id);
    if (local.place.where === "browser" || comparing.place.where === "browser")
      setReloadKey((key) => key + 1);
  };

  const openPreview = () => {
    const standalone = source.standaloneUrl?.(surface);
    if (standalone === undefined) return;
    if (frame.width > 768) {
      window.open(standalone, "_blank");
      return;
    }
    const left = Math.max(0, window.screen.width / 2 - frame.width / 2);
    const top = Math.max(0, window.screen.height / 2 - frame.height / 2);
    const popup = window.open(
      standalone,
      "superwall-preview",
      `toolbar=no,location=no,status=no,menubar=no,scrollbars=no,resizable=no,width=${frame.width},height=${frame.height},top=${top},left=${left}`,
    );
    if (!popup) window.open(standalone, "_blank");
  };

  const hostState = React.useMemo(
    () =>
      hostStateFor({
        surface,
        defaults,
        sourceSamples: source.samples,
        samples,
        written,
        frame: responsive ? undefined : frameDevice,
        theme,
        locale,
        edited,
        applePayPlatform: sheetPlatform,
      }),
    [
      surface,
      defaults,
      source.samples,
      samples,
      written,
      responsive,
      frameDevice,
      theme,
      locale,
      edited,
    ],
  );
  const compareFrameDevice = React.useMemo(
    () => deviceVariablesFor(device, compareWeb, landscape),
    [device, compareWeb, landscape],
  );
  const compareHostState = React.useMemo(
    () =>
      compareWeb === web
        ? hostState
        : hostStateFor({
            surface,
            defaults,
            sourceSamples: source.samples,
            samples,
            written,
            frame: responsive ? undefined : compareFrameDevice,
            theme,
            locale,
            edited,
            applePayPlatform: sheetPlatform,
          }),
    [
      compareWeb,
      web,
      hostState,
      surface,
      defaults,
      source.samples,
      samples,
      written,
      responsive,
      compareFrameDevice,
      theme,
      locale,
      edited,
    ],
  );
  const chrome = responsive ? undefined : chromeFor(device, web && webBrowser === undefined);
  const versions = status.versions ?? [];
  const promotion = {
    target: surface.version ?? picked ?? latestVersion(versions),
    live: liveVersion(versions),
    versions,
    pick: surface.version === undefined ? setPicked : shipping?.pick,
  };
  const versionLabel = (entry: StudioVersion) => `v${entry.version}${entry.live ? " · Live" : ""}`;
  const pushedHint = (entry: StudioVersion) => {
    if (entry.live) return "What SDKs receive today";
    const ago = entry.pushedAt ? timeAgo(entry.pushedAt) : undefined;
    return ago ? `Pushed ${ago}` : "Pushed snapshot";
  };

  const compareOptions: CompareOption[] = [
    ...(surface.origin && hasOriginal(surface)
      ? [
          {
            key: "origin",
            label: "Original",
            hint: isScreenOrigin(surface.origin)
              ? `${SCREEN_FRAMEWORK_LABEL[surface.origin.framework]} screen ${surface.origin.path}, as captured in the simulator`
              : `Dashboard paywall ${surface.origin.paywallId}, as it serves today`,
            target: { type: "origin" } as const,
          },
        ]
      : []),
    ...versions.map((entry) => ({
      key: `version:${entry.version}`,
      label: versionLabel(entry),
      hint: pushedHint(entry),
      target: { type: "version", version: entry.version } as const,
    })),
    ...source.surfaces
      .map((candidate) => ({
        key: `surface:${candidate.kind}/${candidate.id}`,
        label: nameOf(candidate),
        hint: source.compareHint ?? "Local preview",
        target: { type: "surface", surface: candidate } as const,
      }))
      .filter((option) => option.target.surface !== surface),
  ];
  const compareNotice = status.unreachable
    ? `Couldn’t read the pushed versions — ${status.unreachable}`
    : undefined;
  const compared =
    compareWith?.type === "version"
      ? versions.find((entry) => entry.version === compareWith.version)
      : undefined;

  const comparePane =
    compareWith &&
    (compareWith.type === "version"
      ? {
          label: compared ? versionLabel(compared) : `v${compareWith.version}`,
          src: compared ? hostedUrl(compared.url) : undefined,
          title: `${surface.id} v${compareWith.version}`,
          empty: compareNotice ?? "This version is no longer on the dashboard.",
        }
      : compareWith.type === "origin"
        ? {
            label: "Original",
            ...(surface.origin && isScreenOrigin(surface.origin)
              ? { image: surface.origin.screenshot ? originalUrl(surface) : undefined }
              : { src: surface.origin?.url }),
            title: `${surface.id} original`,
            empty:
              surface.origin && isScreenOrigin(surface.origin)
                ? "The original’s screenshot is missing — capture it again with `superwall migrate --screen <path> --screenshot <file>`."
                : "This paywall was not rebuilt from a dashboard paywall or a native screen.",
          }
        : {
            label: nameOf(compareWith.surface),
            src: withReturnLink(source.previewUrl(compareWith.surface), returnLink),
            title: `${nameOf(compareWith.surface)} preview`,
          });

  const groups = React.useMemo((): VariableGroups => {
    const rows = (prefix: string, record: Record<string, unknown> | undefined): VariableRow[] =>
      Object.entries(record ?? {})
        .map(([key, value]) => ({ path: `${prefix}.${key}`, value }))
        .toSorted((a, b) => a.path.localeCompare(b.path));

    const seeded: HostVariables = { ...defaults.user, ...source.samples?.user, ...samples.user };

    return {
      user: rows("user", { ...seeded, ...edited.user, ...written }).map(({ path }): VariableRow => {
        const key = path.slice("user.".length);
        if (key in written) return { path, value: written[key], origin: "written" };
        if (key in seeded) return { path, value: seeded[key] };
        return { path, value: undefined, origin: "added" };
      }),
      device: rows("device", {
        ...previewDevice({
          ...defaults.device,
          ...source.samples?.device,
          ...samples.device,
          ...frameDevice,
        }),
        isApplePayAvailable: applePayOn(sheetPlatform, undefined),
      }).map((row) => (row.path === APPLE_PAY_PATH ? { ...row, hint: APPLE_PAY_HINT } : row)),
      app: [
        {
          path: RETURN_LINK_PATH,
          value: sampledReturnLink,
          hint: RETURN_LINK_HINT,
          options: RETURN_LINK_OPTIONS,
        },
        {
          path: PAYMENT_DOMAINS_PATH,
          value: "app",
          hint: PAYMENT_DOMAINS_HINT,
          options: PAYMENT_DOMAIN_OPTIONS,
        },
      ],
      params: rows("params", { ...defaults.params, ...source.samples?.params }),
      products: Object.entries(surface.products ?? {}).flatMap(([reference, identifier]) =>
        rows(`products.${reference}`, samples.products?.[identifier]),
      ),
    };
  }, [
    defaults,
    source.samples,
    samples,
    written,
    edited.user,
    frameDevice,
    surface.products,
    sheetPlatform,
    sampledReturnLink,
  ]);

  const missingProducts = React.useMemo(() => {
    if (!samples.products) return [];
    return Object.entries(surface.products ?? {})
      .filter(([, identifier]) => samples.products?.[identifier] === undefined)
      .map(([reference, identifier]) => ({ reference, identifier }));
  }, [samples.products, surface.products]);

  const [dismissedProducts, setDismissedProducts] = React.useState(false);
  React.useEffect(() => setDismissedProducts(false), [surface]);
  const unverified = samples.unreachable;
  const shippable = missingProducts.length === 0;
  const overrideCount =
    Object.keys(edited.user ?? {}).length +
    Object.keys(edited.params ?? {}).length +
    Object.keys(edited.device ?? {}).length +
    Object.keys(edited.app ?? {}).length;

  return (
    <>
      <PaywallToasts
        surfaceKey={`${surface.project ?? ""}/${surface.id}`}
        raised={Boolean(unverified)}
      />
      {missingProducts.length > 0 && !dismissedProducts && (
        <MissingProducts
          paywall={surface.id}
          missing={missingProducts}
          onDismiss={() => setDismissedProducts(true)}
        />
      )}
      <TopBar
        title={{
          name: surface.project ?? source.title,
          label: surface.label ?? surface.id,
          ...(surface.label ? { slug: surface.id } : {}),
        }}
        actions={
          <>
            {actions}
            <span className="flex items-center gap-0.5">
              <Tooltip hint="Reload preview">
                <button
                  type="button"
                  className="sw-btn sw-btn--sm sw-btn--icon sw-btn--ghost"
                  aria-label="Reload preview"
                  onClick={() => setReloadKey((key) => key + 1)}
                >
                  <RotateIcon />
                </button>
              </Tooltip>
              {source.standaloneUrl && (
                <Tooltip hint="Open preview">
                  <button
                    type="button"
                    className="sw-btn sw-btn--sm sw-btn--icon sw-btn--ghost"
                    aria-label="Open preview"
                    onClick={openPreview}
                  >
                    <ExternalIcon />
                  </button>
                </Tooltip>
              )}
              <DownloadScreenshot source={source} surface={surface} />
            </span>
            <PreviewOnDevice source={source} surface={surface} />
            {shipping && (
              <ActionMenu
                offered={shipping.offered}
                promotion={promotion}
                progress={progress}
                blocked={
                  shippable
                    ? undefined
                    : `Superwall has no product for ${missingProducts
                        .map((entry) => entry.reference)
                        .join(", ")}`
                }
                onRun={ship}
                onBlocked={() => setDismissedProducts(false)}
              />
            )}
          </>
        }
      />
      <UpdateBanner update={source.update} />
      {unverified && (
        <div
          role="status"
          className="relative z-10 flex flex-none items-center gap-2 border-b border-border bg-warning/8 px-4 py-2 text-sm text-warning-foreground"
        >
          <AlertTriangleIcon />
          <span className="min-w-0 truncate">
            Couldn’t check this paywall’s products{" "}
            <span className="text-warning-foreground/80">· {unverified}</span>
          </span>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        <Canvas
          ref={canvas}
          onZoom={setZoom}
          fitKey={[
            deviceId,
            responsive ? "" : `${frame.width}x${frame.height}`,
            comparePane ? "compare" : "single",
            presentation?.style ?? "",
          ].join(":")}
        >
          <div className="flex flex-col gap-2">
            <div className="flex items-start gap-16">
              {comparePane && (
                <StagePane
                  label={comparePane.label}
                  width={frame.width}
                  height={frame.height}
                  title={comparePane.title}
                  src={"src" in comparePane ? comparePane.src : undefined}
                  image={"image" in comparePane ? comparePane.image : undefined}
                  presentation={
                    comparing.place.where === "browser"
                      ? undefined
                      : compareWith?.type === "surface" && !web
                        ? compareWith.surface.presentation
                        : presentation
                  }
                  hostState={compareHostState}
                  delegate={compareDelegate}
                  sheets={compareSheets}
                  reloadKey={reloadKey}
                  empty={"empty" in comparePane ? comparePane.empty : undefined}
                  chrome={chrome}
                  landscape={landscape}
                  theme={theme}
                  browser={browserFor(comparing.place, compareWeb)}
                  backTo={comparing.place.where === "browser" ? crumbName : undefined}
                />
              )}
              <StagePane
                label={comparePane ? (surface.label ?? "Local") : undefined}
                width={frame.width}
                height={frame.height}
                title={`${surface.id} preview`}
                src={previewSrc}
                presentation={local.place.where === "browser" ? undefined : presentation}
                hostState={hostState}
                delegate={delegate}
                sheets={localSheets}
                reloadKey={reloadKey}
                chrome={chrome}
                landscape={landscape}
                theme={theme}
                browser={browserFor(local.place, web)}
                backTo={local.place.where === "browser" ? crumbName : undefined}
                onResize={
                  responsive
                    ? (next) =>
                        setSize(landscape ? { width: next.height, height: next.width } : next)
                    : undefined
                }
                canvas={canvas}
              />
            </div>
            <CanvasFooter>
              <label className="flex cursor-pointer items-center gap-2 py-1 text-sm text-fg-secondary select-none">
                <Switch
                  label="Introductory offer"
                  checked={hasIntroductoryOffer(hostState)}
                  onChange={(checked) =>
                    setEdited((current) => ({ ...current, introductoryOfferEligible: checked }))
                  }
                />
                Introductory offer
              </label>
            </CanvasFooter>
          </div>
        </Canvas>

        <SidePanel open={panelOpen} title="Variables" onClose={() => setPanelOpen(false)}>
          <VariablesPanel
            overrides={edited}
            groups={groups}
            onChange={setEdited}
            onClearWritten={() => setWrites(undefined)}
          />
        </SidePanel>
      </div>

      <Toolbar>
        <ToolbarGroup label="Zoom">
          <div
            className="flex h-8 flex-none overflow-hidden rounded-sm border border-border transition-colors duration-hover has-[:focus-visible]:border-primary"
            role="group"
            aria-label="Zoom"
          >
            <button
              type="button"
              className={STEPPER}
              aria-label="Zoom out"
              onClick={() => canvas.current?.zoomStep(-1)}
            >
              <MinusIcon className="icon-tertiary" />
            </button>
            <button
              type="button"
              className="min-w-14 border-x border-border px-2 text-sm tabular-nums outline-none transition-colors duration-hover hover:bg-accent focus-visible:bg-accent"
              aria-label="Fit to view"
              aria-pressed={zoom.fitted}
              onClick={() => canvas.current?.fit()}
            >
              {percent(zoom.scale)}
            </button>
            <button
              type="button"
              className={STEPPER}
              aria-label="Zoom in"
              onClick={() => canvas.current?.zoomStep(1)}
            >
              <PlusIcon className="icon-tertiary" />
            </button>
          </div>
        </ToolbarGroup>
        <ToolbarDivider />
        <ToolbarGroup label="Device">
          <Select
            label="Device"
            value={deviceId}
            options={[
              ...STUDIO_DEVICES.map((entry) => ({ value: entry.id, label: entry.name })),
              { value: RESPONSIVE_ID, label: "Responsive" },
            ]}
            onChange={chooseDevice}
          />
          <Tooltip
            side="top"
            align="center"
            hint={landscape ? "Back to portrait" : "Rotate to landscape"}
          >
            <button
              type="button"
              className="sw-btn sw-btn--icon"
              aria-label="Rotate device"
              aria-pressed={landscape}
              onClick={() => setLandscape((value) => !value)}
            >
              <RotateDeviceIcon
                className={`transition-disclosure ${landscape ? "-rotate-90" : ""}`}
              />
            </button>
          </Tooltip>
          <Segmented
            label="Theme"
            value={theme}
            options={[
              { value: "light", label: <SunIcon />, name: "Light" },
              { value: "dark", label: <MoonIcon />, name: "Dark" },
            ]}
            onChange={setTheme}
          />
          {responsive && (
            <span className="flex items-center gap-1.5">
              <SizeInput
                label="Preview width"
                value={frame.width}
                onCommit={(width) => setSize((current) => ({ ...current, width }))}
              />
              <span className="text-fg-tertiary">×</span>
              <SizeInput
                label="Preview height"
                value={frame.height}
                onCommit={(height) => setSize((current) => ({ ...current, height }))}
              />
            </span>
          )}
        </ToolbarGroup>
        {locales.length > 1 && (
          <ToolbarGroup label="Locale">
            <Select
              label="Locale"
              value={locale ?? "default"}
              options={[
                { value: "default", label: "Device" },
                ...locales.map((entry) => ({ value: entry, label: entry })),
              ]}
              onChange={(value) => setLocale(value === "default" ? undefined : value)}
            />
          </ToolbarGroup>
        )}
        <ToolbarDivider />
        {(shipping || compareOptions.length > 0) && (
          <CompareMenu
            active={compareWith}
            options={compareOptions}
            notice={compareNotice}
            onSelect={setCompareWith}
          />
        )}
        <ProductsMenu products={surface.products} samples={samples} pending={samplesPending} />
        <button
          type="button"
          className="sw-btn"
          aria-expanded={panelOpen}
          onClick={() => setPanelOpen((open) => !open)}
        >
          <SlidersIcon />
          Variables
          {overrideCount > 0 && <span className="text-primary tabular-nums">{overrideCount}</span>}
        </button>
      </Toolbar>
    </>
  );
};
