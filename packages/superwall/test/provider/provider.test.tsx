import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ITransport } from "@superwall/runtime";
import { SuperwallProvider } from "../../src";
import { createSuperwall, useProducts, useTranslation, useUser } from "../../src/hooks";
import { PaywallRouter, type Entry, type RouteMap } from "../../src/navigation/index";
import { HOST_STATE_TIMEOUT_MS } from "../../src/provider/context";
import { createHost, createWrapper, flush, testConfig } from "../helpers";

describe("window.paywall interface", () => {
  it("exposes accept/accept64/getAllState and restores on unmount", async () => {
    const view = render(<div />, { wrapper: createWrapper() });
    await flush();

    const paywallWindow = window as typeof window & {
      paywall?: { accept: (messages: unknown[]) => void };
      app?: { getAllState: () => Record<string, unknown> };
    };

    expect(typeof paywallWindow.paywall?.accept).toBe("function");
    expect(paywallWindow.app?.getAllState()).toMatchObject({ products: expect.anything() });

    act(() => {
      paywallWindow.paywall?.accept([
        {
          event_name: "template_variables",
          variables: { products: [{ primary: { price: "$1.00" } }] },
        },
      ]);
    });
    expect(paywallWindow.app?.getAllState()).toMatchObject({
      products: { primary: { price: "$1.00" } },
    });

    view.unmount();
    expect(paywallWindow.paywall).toBeUndefined();
    expect(paywallWindow.app).toBeUndefined();
  });

  it("takes messages on window.app.accept too — the handle the web host calls", async () => {
    const view = render(<div />, { wrapper: createWrapper() });
    await flush();

    const paywallWindow = window as typeof window & {
      app?: {
        accept: (messages: unknown[]) => void;
        getAllState: () => Record<string, unknown>;
        messages?: unknown[];
      };
    };

    expect(typeof paywallWindow.app?.accept).toBe("function");
    expect(paywallWindow.app?.messages).toBeInstanceOf(Array);

    act(() => {
      paywallWindow.app?.accept([
        {
          event_name: "template_variables",
          variables: { products: [{ primary: { price: "$2.00" } }] },
        },
      ]);
    });

    expect(paywallWindow.app?.getAllState()).toMatchObject({
      products: { primary: { price: "$2.00" } },
    });

    view.unmount();
  });
});

describe("without a transport", () => {
  it("talks to the page's host and renders its children without waiting for it", async () => {
    window.history.replaceState({}, "", "/?transport=editor");
    const posted: string[] = [];
    const parent = vi.spyOn(window, "postMessage").mockImplementation((message) => {
      if (typeof message === "string") posted.push(message);
    });

    render(
      <SuperwallProvider config={testConfig}>
        <span>paywall</span>
      </SuperwallProvider>,
    );
    await flush();

    expect(screen.getByText("paywall")).toBeTruthy();
    expect(posted.some((message) => message.includes('"event_name":"ping"'))).toBe(true);
    parent.mockRestore();
  });
});

const silentHost = (): ITransport => ({
  postMessage: () => undefined,
  accept: () => undefined,
  addListener: () => undefined,
  startListening: () => undefined,
});

const UserProbe = ({ seen }: { seen: unknown[] }) => {
  const user = useUser();
  seen.push(user.onboarding_goal);
  return <span>paywall</span>;
};

const opensOnIndex: Entry = () => "index";

describe("waiting for the host", () => {
  it("first renders a surface with an entry with the host's user already in it", async () => {
    window.history.replaceState({}, "", "/?transport=editor");
    const seen: unknown[] = [];
    const { transport } = createHost({ user: { onboarding_goal: "build" } });
    const routes: RouteMap = { index: { default: () => <UserProbe seen={seen} /> } };

    render(
      <SuperwallProvider config={testConfig} transport={transport}>
        <PaywallRouter routes={routes} entry={opensOnIndex} />
      </SuperwallProvider>,
    );
    expect(screen.queryByText("paywall")).toBeNull();

    await flush();

    expect(screen.getByText("paywall")).toBeTruthy();
    expect(seen[0]).toBe("build");
  });

  it("goes ahead with a surface with an entry when the host never answers", () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState({}, "", "/?transport=editor");
      render(
        <SuperwallProvider config={testConfig} transport={silentHost()}>
          <PaywallRouter
            routes={{ index: { default: () => <span>paywall</span> } }}
            entry={opensOnIndex}
          />
        </SuperwallProvider>,
      );

      act(() => vi.advanceTimersByTime(HOST_STATE_TIMEOUT_MS - 1));
      expect(screen.queryByText("paywall")).toBeNull();

      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByText("paywall")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders plain children at once, then with the host's user once it answers", async () => {
    window.history.replaceState({}, "", "/?transport=editor");
    const seen: unknown[] = [];
    const { transport } = createHost({ user: { onboarding_goal: "build" } });

    render(
      <SuperwallProvider config={testConfig} transport={transport}>
        <UserProbe seen={seen} />
      </SuperwallProvider>,
    );
    expect(screen.getByText("paywall")).toBeTruthy();
    expect(seen[0]).toBeUndefined();

    await flush();

    expect(seen.at(-1)).toBe("build");
  });

  it("renders at once on a page with no host to wait for", () => {
    render(
      <SuperwallProvider config={testConfig} transport={silentHost()}>
        <span>paywall</span>
      </SuperwallProvider>,
    );

    expect(screen.getByText("paywall")).toBeTruthy();
  });
});

describe("createSuperwall factory", () => {
  it("returns a typed, working surface", async () => {
    const sw = createSuperwall<{ badge?: string }>();

    const Paywall = () => {
      const { products } = sw.useProducts();
      return <span>{products.length} products</span>;
    };

    render(
      <sw.SuperwallProvider config={testConfig} transport={createHost().transport}>
        <Paywall />
      </sw.SuperwallProvider>,
    );
    await flush();

    await waitFor(() => expect(screen.getByText("2 products")).toBeDefined());
  });
});

describe("guard rails", () => {
  it("hooks throw outside a provider", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => renderHook(() => useProducts())).toThrow(
        "Superwall hooks must be used within a SuperwallProvider",
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("document attributes", () => {
  it("stamps generation and scroll semantics on <html>", async () => {
    render(<div />, { wrapper: createWrapper() });
    await flush();

    expect(document.documentElement.getAttribute("data-sw-generation")).toBe("5");
    expect(document.documentElement.getAttribute("data-sw-scroll")).toBe("true");
  });

  it("tracks scrollEnabled from the config", async () => {
    render(<div />, {
      wrapper: createWrapper({ config: { ...testConfig, scrollEnabled: false } }),
    });
    await flush();

    expect(document.documentElement.getAttribute("data-sw-scroll")).toBe("false");
  });

  const perPlatform = { ...testConfig, scrollEnabled: { ios: false, android: true } };

  it("resolves the ios scrollEnabled on an iOS device", async () => {
    render(<div />, { wrapper: createWrapper({ config: perPlatform }) });
    await flush();

    await waitFor(() =>
      expect(document.documentElement.getAttribute("data-sw-scroll")).toBe("false"),
    );
  });

  it("applies the android settings on an Android device", async () => {
    document.documentElement.setAttribute("data-sw-scroll", "false");
    render(<div />, {
      wrapper: createWrapper({
        config: perPlatform,
        host: { device: { platform: "Android", deviceModel: "Pixel 10" } },
      }),
    });
    await flush();

    await waitFor(() =>
      expect(document.documentElement.getAttribute("data-sw-scroll")).toBe("true"),
    );
  });

  it("paints the android background on an Android device", async () => {
    render(<div />, {
      wrapper: createWrapper({
        config: { ...testConfig, background: { ios: "#000000", android: "#ffffff" } },
        host: { device: { platform: "Android", deviceModel: "Pixel 10" } },
      }),
    });
    await flush();

    await waitFor(() =>
      expect(document.documentElement.style.backgroundColor).toBe("rgb(255, 255, 255)"),
    );
  });

  it("resolves the ios values on a Mac", async () => {
    render(<div />, {
      wrapper: createWrapper({
        config: { ...testConfig, scrollEnabled: { ios: false, android: true } },
        host: { device: { platform: "macOS", isMac: true } },
      }),
    });
    await flush();

    await waitFor(() =>
      expect(document.documentElement.getAttribute("data-sw-scroll")).toBe("false"),
    );
  });

  it("keeps the built attribute until the host reports a platform", async () => {
    document.documentElement.setAttribute("data-sw-scroll", "false");
    render(<div />, {
      wrapper: createWrapper({ config: perPlatform, host: { device: { platform: "" } } }),
    });
    await flush();

    expect(document.documentElement.getAttribute("data-sw-scroll")).toBe("false");
  });

  it("applies a shared scrollEnabled before the platform is known when another setting is per platform", async () => {
    document.documentElement.setAttribute("data-sw-scroll", "true");
    document.documentElement.setAttribute("data-sw-presentation", "modal");
    render(<div />, {
      wrapper: createWrapper({
        config: {
          ...testConfig,
          scrollEnabled: false,
          presentation: { ios: { style: "drawer" }, android: { style: "modal" } },
        },
        host: { device: { platform: "" } },
      }),
    });
    await flush();

    expect(document.documentElement.getAttribute("data-sw-scroll")).toBe("false");
    expect(document.documentElement.getAttribute("data-sw-presentation")).toBe("modal");
  });

  it("clears the previous background when the platform has none", async () => {
    document.documentElement.style.backgroundColor = "#000000";
    render(<div />, {
      wrapper: createWrapper({
        config: { ...testConfig, background: { ios: "#000000" } },
        host: { device: { platform: "Android", deviceModel: "Pixel 10" } },
      }),
    });
    await flush();

    await waitFor(() => expect(document.documentElement.style.backgroundColor).toBe(""));
  });

  it("keeps the built background until the host reports a platform", async () => {
    document.documentElement.style.backgroundColor = "#000000";
    render(<div />, {
      wrapper: createWrapper({
        config: { ...testConfig, background: { ios: "#000000" } },
        host: { device: { platform: "" } },
      }),
    });
    await flush();

    expect(document.documentElement.style.backgroundColor).toBe("rgb(0, 0, 0)");
  });
});

describe("document language", () => {
  const rtlConfig = {
    ...testConfig,
    localization: {
      defaultLocale: "en",
      messages: {
        en: { paywall: { title: "Go Pro" } },
        ar: { paywall: { title: "احصل على Pro" } },
        ur_PK: { paywall: { title: "پرو حاصل کریں" } },
      },
    },
  };

  it("sets lang and dir from the device locale", async () => {
    render(<div />, { wrapper: createWrapper({ config: rtlConfig }) });
    await flush();

    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");
  });

  it("follows setLocale to right to left and back", async () => {
    const { result } = renderHook(() => useTranslation(), {
      wrapper: createWrapper({ config: rtlConfig }),
    });
    await flush();

    act(() => result.current.setLocale("ar"));
    expect(result.current.locale).toBe("ar");
    expect(document.documentElement.lang).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");

    act(() => result.current.setLocale("en"));
    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");
  });

  it("writes an underscore locale as a BCP 47 tag", async () => {
    const { result } = renderHook(() => useTranslation(), {
      wrapper: createWrapper({ config: rtlConfig }),
    });
    await flush();

    act(() => result.current.setLocale("ur_PK"));
    expect(document.documentElement.lang).toBe("ur-PK");
    expect(document.documentElement.dir).toBe("rtl");
  });
});
