import * as React from "react";
import { useColorScheme } from "../hooks/useColorScheme";
import {
  backgroundOf,
  configFor,
  createSuperwallSession,
  detectSuperwallHost,
  INSET_EDGES,
  isPlatformSetting,
  insetsOf,
  languageTag,
  localeDirection,
  pendingHostMessages,
  type ITransport,
  type SuperwallConfig,
  type SuperwallDeviceVariables,
  type SuperwallProduct,
  type SuperwallProductVariables,
  type SuperwallResolvedConfig,
  type SuperwallSession,
  type ResolvedBackground,
} from "@superwall/runtime";
import { simulateApplePay } from "../checkout/applePay/available";
import { trackPurchaseSurfaces } from "../checkout/surface";
import { readTeleportBoot } from "../checkout/teleport/boot";
import { configuredTeleportFor } from "../checkout/teleport/flow";
import { documentAttributes, HOST_ATTRIBUTE_NAMES, hostAttributes } from "../document";
import { type DevicePlatform, idiomOf, PHONE_LANDSCAPE_QUERY, platformOf } from "../device";
import { hostOf, type SuperwallHost } from "../host";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useSuperwallSnapshot } from "../hooks/useSuperwallSnapshot";
import "./insets.css";

const SuperwallContext = React.createContext<SuperwallSession | null>(null);
const HostStateContext = React.createContext(true);

/** How long a surface with `entry` waits for its host's first state before rendering without it. Nothing else waits. */
export const HOST_STATE_TIMEOUT_MS = 3000;

const useHostState = (session: SuperwallSession): boolean => {
  const [arrived, setArrived] = React.useState(() => !detectSuperwallHost());

  React.useLayoutEffect(() => {
    if (arrived) return;
    const arrive = () => setArrived(true);
    const timer = setTimeout(arrive, HOST_STATE_TIMEOUT_MS);
    const off = session.on("template_variables", arrive);
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [arrived, session]);

  return arrived;
};

export type SuperwallProviderProps = React.PropsWithChildren<{
  config?: SuperwallConfig;
  transport?: ITransport;
  inlineProducts?: Readonly<Record<string, SuperwallProductVariables>>;
}>;

export const SuperwallProvider = ({
  children,
  config,
  transport,
  inlineProducts,
}: SuperwallProviderProps) => {
  const ownedSession = React.useRef<SuperwallSession | null>(null);
  const ownedTransport = React.useRef<ITransport | undefined>(undefined);

  if (ownedSession.current === null || ownedTransport.current !== transport) {
    ownedTransport.current = transport;
    const boot = readTeleportBoot();
    ownedSession.current = createSuperwallSession({
      config,
      transport,
      inlineProducts,
      variables: boot?.variables,
      introductoryOffer:
        boot?.hasIntroductoryOffer === undefined
          ? undefined
          : { eligible: boot.hasIntroductoryOffer },
    });
  }

  const value = ownedSession.current;

  React.useLayoutEffect(() => trackPurchaseSurfaces(value), [value]);

  React.useLayoutEffect(() => {
    const paywallWindow = window as typeof window & {
      paywall?: unknown;
      app?: unknown;
      __sw_runtime_session?: unknown;
    };

    const previousPaywall = paywallWindow.paywall;
    const previousApp = paywallWindow.app;
    const previousRuntimeSession = paywallWindow.__sw_runtime_session;
    const paywallInterface = {
      accept: value.accept.bind(value),
      accept64: value.accept64.bind(value),
    };
    const appInterface = {
      getAllState: () => value.getSnapshot().state,
      accept: value.accept.bind(value),
      accept64: value.accept64.bind(value),
      messages: pendingHostMessages(),
    };

    paywallWindow.paywall = paywallInterface;
    paywallWindow.app = appInterface;
    paywallWindow.__sw_runtime_session = value;

    return () => {
      if (paywallWindow.paywall === paywallInterface) {
        paywallWindow.paywall = previousPaywall;
      }
      if (paywallWindow.app === appInterface) {
        paywallWindow.app = previousApp;
      }
      if (paywallWindow.__sw_runtime_session === value) {
        paywallWindow.__sw_runtime_session = previousRuntimeSession;
      }
    };
  }, [value]);

  const ready = useHostState(value);

  // Begin listening and send the handshake ping, once per session. A single
  // `start()` call: the session ignores a repeat once it is listening.
  const pingedSession = React.useRef<SuperwallSession | null>(null);
  React.useLayoutEffect(() => {
    const firstStart = pingedSession.current !== value;
    value.start({ sendPing: firstStart });
    if (firstStart) {
      pingedSession.current = value;
    }
  }, [value]);

  React.useEffect(() => {
    if (config) {
      value.configure(config);
    }
  }, [config, value]);

  return React.createElement(
    SuperwallContext.Provider,
    { value },
    React.createElement(PlatformDocument, { config }),
    React.createElement(DocumentLanguage),
    React.createElement(StudioApplePay),
    React.createElement(HostStateContext.Provider, { value: ready }, children),
  );
};

// Use the native model before the host's first reply, without putting a
// provisional device into the session or exposing it through hooks.
const layoutDevice = (device: SuperwallDeviceVariables): SuperwallDeviceVariables => {
  if (device.platform || idiomOf(device) || hostOf() !== "ios-sdk") return device;
  const preload = (window as Window & { __SW_DEVICE_PRELOAD__?: { deviceModel?: unknown } })
    .__SW_DEVICE_PRELOAD__;
  const model = preload?.deviceModel;
  if (typeof model === "string" && /^(iPhone|iPad)\d+,\d+$/.test(model)) {
    return { ...device, platform: "ios", deviceModel: model };
  }

  // Older SDKs only preload locale. A sheet's viewport can be much shorter
  // than the screen, so use the latter to reserve the unknown phone floors.
  const { width, height } = window.screen;
  const short = Math.min(width, height);
  return short > 0 && short < 500 && Math.max(width, height) >= 2 * short
    ? { ...device, platform: "ios", interfaceType: "iphone" }
    : device;
};

const PlatformDocument = ({
  config,
}: {
  config: SuperwallConfig | undefined;
}): React.ReactElement => {
  const device = layoutDevice(useSuperwallSnapshot().device);
  const platform = platformOf(device);
  const resolved = React.useMemo(() => configFor(config, platform), [config, platform]);
  const background = React.useMemo(() => backgroundOf(resolved?.background), [resolved]);
  const keepBuiltBackground =
    platform === undefined && isPlatformSetting("background", config?.background);

  return React.createElement(
    React.Fragment,
    null,
    React.createElement(ColorScheme, { background, keepBuiltBackground }),
    React.createElement(DocumentAttributes, { config, platform }),
    React.createElement(Insets, { insets: resolved?.insets }),
    React.createElement(HostAttributes, { device }),
  );
};

const ATTRIBUTE_SETTINGS: Readonly<Record<string, "scrollEnabled" | "presentation">> = {
  "data-sw-scroll": "scrollEnabled",
  "data-sw-presentation": "presentation",
};

const DocumentAttributes = ({
  config,
  platform,
}: {
  config: SuperwallConfig | undefined;
  platform: DevicePlatform | undefined;
}): null => {
  React.useLayoutEffect(() => {
    for (const [name, attribute] of Object.entries(documentAttributes(config, platform))) {
      const setting = ATTRIBUTE_SETTINGS[name];
      if (
        platform === undefined &&
        setting !== undefined &&
        isPlatformSetting(setting, config?.[setting])
      ) {
        continue;
      }
      document.documentElement.setAttribute(name, attribute);
    }
  }, [config, platform]);

  return null;
};

const DocumentLanguage = (): null => {
  const { locale } = useSuperwallSnapshot();

  React.useLayoutEffect(() => {
    const root = document.documentElement;
    root.lang = languageTag(locale);
    root.dir = localeDirection(locale);
  }, [locale]);

  return null;
};

const Insets = ({ insets }: { insets: SuperwallResolvedConfig["insets"] }): null => {
  React.useLayoutEffect(() => {
    const resolved = insetsOf(insets);
    const style = document.documentElement.style;
    for (const edge of INSET_EDGES) {
      const value = resolved[edge];
      if (value === undefined) style.removeProperty(`--sw-inset-${edge}`);
      else style.setProperty(`--sw-inset-${edge}`, value);
    }
  }, [insets]);

  return null;
};

const notOnWebHalf = () => false;
const noSubscription = () => () => {};

const useStudioWebHalf = (device: SuperwallDeviceVariables): boolean => {
  const session = React.useContext(SuperwallContext);
  const landscape = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  const teleporter =
    session !== null && hostOf() === "studio" ? configuredTeleportFor?.(session) : undefined;
  const onWebHalf = teleporter?.kind === "app" ? () => teleporter.inFlight() : notOnWebHalf;
  const webHalf = React.useSyncExternalStore(
    teleporter?.subscribe ?? noSubscription,
    onWebHalf,
    onWebHalf,
  );
  return webHalf && !(landscape && idiomOf(device) === "phone");
};

const HostAttributes = ({ device }: { device: SuperwallDeviceVariables }): null => {
  const webHalf = useStudioWebHalf(device);

  React.useLayoutEffect(() => {
    const root = document.documentElement;
    const host: SuperwallHost = webHalf ? "web-teleport" : hostOf();
    const attributes = hostAttributes(device, host);
    for (const name of HOST_ATTRIBUTE_NAMES) {
      const value = attributes[name];
      if (value === undefined) root.removeAttribute(name);
      else root.setAttribute(name, value);
    }
    // The platform stylesheet pins `cursor: default` on everything outside a
    // web2app body. A web host (the Web SDK's frame) has to opt in itself: the
    // host page cannot reach this cross-origin document.
    document.body.classList.toggle("web2app", attributes["data-sw-platform"] === "web");

    const insets = host === "web-teleport" ? undefined : device.safeAreaInsets;
    for (const edge of INSET_EDGES) {
      const value = insets?.[edge];
      if (typeof value === "number")
        root.style.setProperty(`--sw-safe-area-floor-${edge}`, `${value}px`);
      else root.style.removeProperty(`--sw-safe-area-floor-${edge}`);
    }
  }, [device, webHalf]);

  return null;
};

const StudioApplePay = (): null => {
  const { device } = useSuperwallSnapshot();
  const override =
    hostOf() === "studio" && typeof device.isApplePayAvailable === "boolean"
      ? device.isApplePayAvailable
      : undefined;

  React.useLayoutEffect(() => {
    simulateApplePay(override);
    return () => simulateApplePay(undefined);
  }, [override]);

  return null;
};

const ColorScheme = ({
  background,
  keepBuiltBackground,
}: {
  background?: ResolvedBackground;
  keepBuiltBackground: boolean;
}): null => {
  const scheme = useColorScheme();

  React.useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", scheme === "dark");
    root.classList.toggle("light", scheme === "light");
    root.style.colorScheme = scheme;
    if (background) {
      root.style.backgroundColor =
        scheme === "dark" ? (background.dark ?? background.light) : background.light;
    } else if (!keepBuiltBackground) {
      root.style.removeProperty("background-color");
    }
  }, [scheme, background, keepBuiltBackground]);

  return null;
};

export const useHostStateArrived = (): boolean => React.useContext(HostStateContext);

export const useSuperwallSession = <
  TProduct extends SuperwallProduct = SuperwallProduct,
>(): SuperwallSession<TProduct> => {
  const session = React.useContext(SuperwallContext);

  if (!session) {
    throw new Error("Superwall hooks must be used within a SuperwallProvider");
  }

  // The context stores the base-typed session; this reapplies the caller's
  // custom-variables claim (typed `createSuperwall<T>()` bundles) — the same
  // unverifiable-claim seam as `createSuperwallSession`. Every typed hook
  // derives from this one downcast.
  return session as SuperwallSession<TProduct>;
};
