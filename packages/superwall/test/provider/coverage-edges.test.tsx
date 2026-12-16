import { useLayoutEffect } from "react";
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSuperwall } from "../../src/hooks";
import { useDevice } from "../../src/hooks/useDevice";
import { createHost, createWrapper, flush, renderWithProvider, testConfig } from "../helpers";
import { LANDSCAPE_PHONE, PORTRAIT_PHONE, SHORT_PORTRAIT_DRAWER, stubViewport } from "../viewport";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useDevice orientation", () => {
  it("derives orientation from the viewport and tracks changes", async () => {
    const viewport = stubViewport(PORTRAIT_PHONE);
    const view = renderWithProvider(() => useDevice());
    await flush();

    expect(view.result.current.orientation).toBe("portrait");

    act(() => viewport.resize(LANDSCAPE_PHONE));
    expect(view.result.current.orientation).toBe("landscape");

    view.unmount();
    expect(viewport.listeners.size).toBe(0);
  });

  it("reads a short drawer on a portrait iPhone as portrait, though it is wider than tall", async () => {
    stubViewport(SHORT_PORTRAIT_DRAWER);
    const view = renderWithProvider(() => useDevice(), {
      host: { device: { deviceModel: "iPhone18,3" } },
    });
    await flush();

    expect(view.result.current.orientation).toBe("portrait");
  });

  it("reads an iPhone held in landscape as landscape", async () => {
    stubViewport({ width: 874, height: 300 });
    const view = renderWithProvider(() => useDevice(), {
      host: { device: { deviceModel: "iPhone18,3" } },
    });
    await flush();

    expect(view.result.current.orientation).toBe("landscape");
  });

  it("follows the viewport's aspect ratio off a phone", async () => {
    stubViewport(SHORT_PORTRAIT_DRAWER);
    const view = renderWithProvider(() => useDevice(), {
      host: { device: { deviceModel: "iPad16,3" } },
    });
    await flush();

    expect(view.result.current.orientation).toBe("landscape");
  });
});

describe("createSuperwall typed bundle", () => {
  it("provides a working provider and hooks bound to the custom variables type", async () => {
    const superwall = createSuperwall<{ badge?: string }>();

    const view = renderHook(
      () => ({
        products: superwall.useProducts(),
        purchase: superwall.usePurchase(),
        actions: superwall.useActions(),
        device: superwall.useDevice(),
        user: superwall.useUser(),
        variables: superwall.useVariables(),
        introductoryOffer: superwall.useIntroductoryOffer(),
        translation: superwall.useTranslation(),
        session: superwall.useSuperwallSession(),
        snapshot: superwall.useSuperwallSnapshot(),
      }),
      {
        wrapper: ({ children }) => (
          <superwall.SuperwallProvider config={testConfig} transport={createHost().transport}>
            {children}
          </superwall.SuperwallProvider>
        ),
      },
    );
    await flush();

    expect(view.result.current.products.products.length).toBeGreaterThan(0);
    expect(view.result.current.translation.t("paywall.title")).toBe("Go Pro");
    expect(view.result.current.snapshot.status).toBe("listening");
    expect(view.result.current.session.getSnapshot().status).toBe("listening");
  });
});

describe("paywall interface exposure", () => {
  it("does not clobber globals someone else replaced before unmount", async () => {
    const view = render(<div />, { wrapper: createWrapper() });
    await flush();

    const paywallWindow = window as typeof window & {
      paywall?: unknown;
      app?: unknown;
      __sw_runtime_session?: unknown;
    };
    const foreign = { theirs: true };
    paywallWindow.paywall = foreign;
    paywallWindow.app = foreign;
    paywallWindow.__sw_runtime_session = foreign;

    view.unmount();

    expect(paywallWindow.paywall).toBe(foreign);
    expect(paywallWindow.app).toBe(foreign);
    expect(paywallWindow.__sw_runtime_session).toBe(foreign);

    delete paywallWindow.paywall;
    delete paywallWindow.app;
    delete paywallWindow.__sw_runtime_session;
  });
});

describe("host attributes on the document", () => {
  it.each([
    ["iPhone14,2", "phone", "notch"],
    ["iPhone15,2", "phone", "island"],
    ["iPhone14,6", "phone", "none"],
    ["iPhone19,4", "phone", "strip"],
    ["iPad16,3", "tablet", undefined],
  ] as const)(
    "uses the preloaded %s cutout before first paint without seeding hooks",
    async (model, idiom, cutout) => {
      vi.stubGlobal("webkit", { messageHandlers: { paywallMessageHandler: {} } });
      vi.stubGlobal("screen", PORTRAIT_PHONE);
      vi.stubGlobal("__SW_DEVICE_PRELOAD__", { deviceLocale: "en_US", deviceModel: model });
      const root = document.documentElement;
      const read = () => {
        const { swPlatform, swIdiom, swCutout } = root.dataset;
        return [swPlatform, swIdiom, swCutout];
      };
      const first: ReturnType<typeof read>[] = [];
      const view = renderWithProvider(
        () => {
          useLayoutEffect(() => {
            first.push(read());
          }, []);
          return useDevice();
        },
        { host: { device: { deviceModel: model } } },
      );
      expect(first).toEqual([["ios", idiom, cutout]]);
      expect(view.result.current.deviceModel).toBeUndefined();
      await flush();
      expect(read()).toEqual(first[0]);
      expect(view.result.current.deviceModel).toBe(model);
    },
  );

  it.each([null, {}, { deviceModel: 42 }, { deviceModel: "unknown" }])(
    "keeps the existing native screen fallback for an unusable preload %j",
    async (preload) => {
      vi.stubGlobal("webkit", { messageHandlers: { paywallMessageHandler: {} } });
      vi.stubGlobal("screen", PORTRAIT_PHONE);
      vi.stubGlobal("__SW_DEVICE_PRELOAD__", preload);
      renderWithProvider(() => null, { host: { device: { deviceModel: "iPhone14,2" } } });
      expect(document.documentElement.dataset.swIdiom).toBe("phone");
      expect(document.documentElement.dataset.swCutout).toBeUndefined();
      await flush();
      expect(document.documentElement.dataset.swCutout).toBe("notch");
    },
  );

  it.each([PORTRAIT_PHONE, LANDSCAPE_PHONE])(
    "reserves the iPhone safe area before first paint on a $width × $height screen",
    async (screen) => {
      vi.stubGlobal("webkit", { messageHandlers: { paywallMessageHandler: {} } });
      vi.stubGlobal("screen", screen);
      stubViewport(SHORT_PORTRAIT_DRAWER);
      const root = document.documentElement;
      const read = () => [
        root.dataset.swPlatform,
        root.dataset.swIdiom,
        root.dataset.swCutout,
        root.dataset.swPresentation,
        root.style.getPropertyValue("--sw-inset-top"),
      ];
      const first: ReturnType<typeof read>[] = [];
      const view = renderWithProvider(
        () => {
          useLayoutEffect(() => {
            first.push(read());
          }, []);
          return useDevice();
        },
        {
          config: {
            ...testConfig,
            insets: { ios: { top: 8 } },
            presentation: { ios: { style: "modal" } },
          },
          host: { device: { deviceModel: "iPhone15,2" } },
        },
      );
      expect(first).toEqual([["ios", "phone", undefined, "modal", "8px"]]);
      expect(view.result.current.deviceModel).toBeUndefined();
      await flush();
      expect(read()).toEqual(["ios", "phone", "island", "modal", "8px"]);
    },
  );

  it.each([
    [false, PORTRAIT_PHONE],
    [true, { width: 375, height: 667 }],
    [true, { width: 820, height: 1180 }],
    [true, { width: 2560, height: 1080 }],
    [true, { width: 0, height: 0 }],
  ] as const)(
    "does not assume a tall iPhone for bridge %s and screen %j",
    async (bridge, screen) => {
      if (bridge) vi.stubGlobal("webkit", { messageHandlers: { paywallMessageHandler: {} } });
      vi.stubGlobal("screen", screen);
      renderWithProvider(() => null);
      expect(document.documentElement.dataset.swIdiom).toBeUndefined();
      await flush();
    },
  );

  it("replaces the provisional floor with the actual SDK report even if the screen was misleading", async () => {
    vi.stubGlobal("webkit", { messageHandlers: { paywallMessageHandler: {} } });
    vi.stubGlobal("screen", PORTRAIT_PHONE);
    vi.stubGlobal("__SW_DEVICE_PRELOAD__", { deviceModel: "iPhone14,2" });
    renderWithProvider(() => null, { host: { device: { deviceModel: "iPad16,3" } } });
    expect(document.documentElement.dataset.swIdiom).toBe("phone");
    await flush();
    expect(document.documentElement.dataset.swIdiom).toBe("tablet");
  });

  it("stamps platform, idiom and cutout from what the host reports, and clears what it doesn't", async () => {
    const view = renderWithProvider(() => null, {
      host: {
        device: { platform: "iOS", interfaceType: "iphone", deviceModel: "iPhone18,3" },
      },
    });
    await flush();
    const root = document.documentElement;
    expect(root.getAttribute("data-sw-platform")).toBe("ios");
    expect(root.getAttribute("data-sw-idiom")).toBe("phone");
    expect(root.getAttribute("data-sw-cutout")).toBe("island");
    view.unmount();

    renderWithProvider(() => null, {
      host: { device: { platform: "Android", deviceModel: "Pixel 10" } },
    });
    await flush();
    expect(root.getAttribute("data-sw-platform")).toBe("android");
    expect(root.hasAttribute("data-sw-idiom")).toBe(false);
    expect(root.hasAttribute("data-sw-cutout")).toBe(false);
  });
});

describe("simulated safe area from the host", () => {
  it("turns reported insets into floors and clears them when the host stops reporting", async () => {
    const view = renderWithProvider(() => null, {
      host: {
        device: {
          platform: "iOS",
          deviceModel: "iPhone19,4",
          safeAreaInsets: { top: 0, right: 84, bottom: 34, left: 0 },
        },
      },
    });
    await flush();
    const style = document.documentElement.style;
    expect(document.documentElement.getAttribute("data-sw-cutout")).toBe("strip");
    expect(style.getPropertyValue("--sw-safe-area-floor-top")).toBe("0px");
    expect(style.getPropertyValue("--sw-safe-area-floor-right")).toBe("84px");
    expect(style.getPropertyValue("--sw-safe-area-floor-bottom")).toBe("34px");
    view.unmount();

    renderWithProvider(() => null, { host: { device: { platform: "iOS" } } });
    await flush();
    expect(style.getPropertyValue("--sw-safe-area-floor-right")).toBe("");
  });

  it("reports the cutout through useDevice", async () => {
    const { result } = renderWithProvider(() => useDevice(), {
      host: { device: { deviceModel: "iPhone19,4" } },
    });
    await flush();
    expect(result.current.cutout).toBe("strip");
  });
});

const teleportFromIPhone = () =>
  Reflect.set(window, "__SW_TELEPORT__", {
    id: "v1:tp",
    route: "checkout",
    variables: {
      deviceProperties: {
        platform: "iOS",
        interfaceType: "iphone",
        deviceModel: "iPhone17,1",
        safeAreaInsets: { top: 62, right: 0, bottom: 34, left: 0 },
      },
    },
  });

describe("a teleported page in the browser", () => {
  afterEach(() => {
    Reflect.deleteProperty(window, "__SW_TELEPORT__");
  });

  it("describes the browser, not the app's iPhone, so no in-app floors apply", async () => {
    teleportFromIPhone();
    renderWithProvider(() => null);
    await flush();
    const root = document.documentElement;
    expect(root.getAttribute("data-sw-platform")).toBe("web");
    expect(root.hasAttribute("data-sw-idiom")).toBe(false);
    expect(root.hasAttribute("data-sw-cutout")).toBe(false);
    for (const edge of ["top", "right", "bottom", "left"])
      expect(root.style.getPropertyValue(`--sw-safe-area-floor-${edge}`)).toBe("");
    expect(document.body.classList.contains("web2app")).toBe(true);
  });

  it("still reports the app's platform through useDevice", async () => {
    teleportFromIPhone();
    const { result } = renderWithProvider(() => useDevice());
    await flush();
    expect(result.current.platform).toBe("iOS");
    expect(result.current.hostPlatform).toBe("ios");
    expect(result.current.host).toBe("web-teleport");
  });
});

describe("web2app body on a web host", () => {
  it("marks the body web2app for a web host and clears it for a native one", async () => {
    const web = renderWithProvider(() => null, { host: { device: { platform: "web" } } });
    await flush();
    expect(document.body.classList.contains("web2app")).toBe(true);
    web.unmount();

    renderWithProvider(() => null, { host: { device: { platform: "iOS" } } });
    await flush();
    expect(document.body.classList.contains("web2app")).toBe(false);
  });
});

describe("insets on the document", () => {
  it("writes configured insets as --sw-inset-* and leaves safe-area edges to the stylesheet", async () => {
    const style = document.documentElement.style;
    const view = renderWithProvider(() => null, {
      config: { ...testConfig, insets: { top: 0, bottom: "none", right: "1rem" } },
    });
    await flush();
    expect(style.getPropertyValue("--sw-inset-top")).toBe("0px");
    expect(style.getPropertyValue("--sw-inset-bottom")).toBe("0px");
    expect(style.getPropertyValue("--sw-inset-right")).toBe("1rem");
    expect(style.getPropertyValue("--sw-inset-left")).toBe("");
    view.unmount();

    renderWithProvider(() => null, { config: testConfig });
    await flush();
    expect(style.getPropertyValue("--sw-inset-top")).toBe("");
    expect(style.getPropertyValue("--sw-inset-right")).toBe("");
  });
});

describe("background on the document", () => {
  it("paints the light color, then the dark one when the host reports dark", async () => {
    const view = renderWithProvider(() => null, {
      config: { ...testConfig, background: { light: "#ffffff", dark: "#000000" } },
      host: { device: { interfaceStyle: "Light" } },
    });
    await flush();
    expect(document.documentElement.style.backgroundColor).toBe("rgb(255, 255, 255)");
    view.unmount();

    renderWithProvider(() => null, {
      config: { ...testConfig, background: { light: "#ffffff", dark: "#000000" } },
      host: { device: { interfaceStyle: "Dark" } },
    });
    await flush();
    expect(document.documentElement.style.backgroundColor).toBe("rgb(0, 0, 0)");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("falls back to the light color for a paywall with no dark one", async () => {
    renderWithProvider(() => null, {
      config: { ...testConfig, background: "#123456" },
      host: { device: { interfaceStyle: "Dark" } },
    });
    await flush();
    expect(document.documentElement.style.backgroundColor).toBe("rgb(18, 52, 86)");
  });
});
