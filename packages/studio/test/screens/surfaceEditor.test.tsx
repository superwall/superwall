import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SurfaceEditor } from "../../src/screens/SurfaceEditor";
import { StudioHostProvider } from "../../src/lib/studio-host";

const renderEditor = (element: React.ReactElement<React.ComponentProps<typeof SurfaceEditor>>) =>
  render(
    <StudioHostProvider mode="local" home={{ href: "/", navigate: () => {} }}>
      {element}
    </StudioHostProvider>,
  );
import { devServerActions } from "../../src/lib/actions";
import { snapshotPreviewUrl } from "../../src/lib/preview";
import type { StudioSource, StudioSurface } from "../../src/lib/surfaces";

const switched = () =>
  waitFor(
    () => {
      expect(screen.queryAllByTestId("leaving-screen")).toEqual([]);
      expect(screen.queryAllByTestId("returning-app")).toEqual([]);
      for (const frame of screen.getAllByTestId("device-screen"))
        expect(frame.className).not.toContain("sw-switch");
    },
    { timeout: 3000 },
  );

/**
 * The hosted shape: one paywall, several sealed versions, each a surface with
 * a label, previewed straight from its published snapshot and hosted by the
 * studio the way the visual editor hosts a paywall.js document.
 */
const live: StudioSurface = {
  kind: "paywall",
  id: "plus-upgrade",
  label: "v12 · Live",
  routes: [],
  locales: [],
  products: { annual: "pro_5999_year" },
  paywallId: "208540",
  paywallIdentifier: "plus_upgrade",
};
const pushed: StudioSurface = { ...live, label: "v13" };

const source: StudioSource = {
  title: "Plus Upgrade",
  surfaces: [pushed, live],
  compareHint: "Published snapshot",
  previewUrl: snapshotPreviewUrl((surface) =>
    surface === live ? "https://cdn.test/v12.html" : "https://cdn.test/v13.html",
  ),
};

const preview = (): HTMLIFrameElement => {
  const frames = screen.getAllByTitle("plus-upgrade preview");
  const last = frames[frames.length - 1];
  if (!(last instanceof HTMLIFrameElement)) throw new Error("no preview frame");
  return last;
};

const hostOf = (frame: HTMLIFrameElement) => {
  if (!frame.contentWindow) throw new Error("iframe without a window");
  const target = frame.contentWindow;
  const post = vi.spyOn(target, "postMessage").mockImplementation(() => {});
  const ping = () =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            direction: "from_paywall",
            payload: { events: [{ event_name: "ping", substitutions: [], page_styles: [] }] },
          }),
          source: target,
        }),
      );
    });
  const sent = () =>
    post.mock.calls.map(([message]) => {
      if (typeof message !== "string") throw new Error("host must post strings");
      const envelope: { payload: { events: Record<string, unknown>[] } } = JSON.parse(message);
      return envelope.payload.events;
    });
  return { ping, sent };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SurfaceEditor hosting a published paywall", () => {
  it("previews the snapshot the host resolves, over the editor transport", () => {
    renderEditor(<SurfaceEditor source={source} surface={live} samples={{}} />);
    const url = new URL(preview().src);
    expect(`${url.origin}${url.pathname}`).toBe("https://cdn.test/v12.html");
    expect(url.searchParams.get("transport")).toBe("editor");
    expect(url.searchParams.has("sw_preview")).toBe(false);
    expect(url.searchParams.has("theme")).toBe(false);
    expect(screen.getByText("Plus Upgrade / v12 · Live · plus-upgrade")).toBeTruthy();
  });

  it("shows an update below the top bar, so the bar never moves", () => {
    renderEditor(
      <SurfaceEditor
        source={{
          ...source,
          update: {
            current: "2.5.2",
            latest: "3.0.0",
            kind: "major",
            command: "superwall upgrade",
            notes: "https://github.com/superwall/superwall/releases/tag/v3.0.0",
          },
        }}
        surface={live}
        samples={{}}
      />,
    );
    const title = screen.getByText("Plus Upgrade / v12 · Live · plus-upgrade");
    const banner = screen.getByText("Major update available");
    expect(title.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("answers the paywall's ping with the version's products and identity", () => {
    renderEditor(
      <SurfaceEditor
        source={source}
        surface={live}
        samples={{ products: { pro_5999_year: { price: "$59.99", trialPeriodDays: 7 } } }}
      />,
    );
    const host = hostOf(preview());
    host.ping();

    const [burst] = host.sent();
    expect(burst?.map((event) => event.event_name)).toEqual([
      "template_variables",
      "experiment",
      "products",
      "template_substitutions_prefix",
      "paywall_open",
    ]);
    expect(burst?.[0]).toMatchObject({
      variables: {
        device: { platform: "iOS", interfaceStyle: "Light" },
        products: [{ annual: { price: "$59.99", trialPeriodDays: 7 } }],
      },
    });
    expect(burst?.[2]).toEqual({
      event_name: "products",
      products: [{ product: "annual", productId: "pro_5999_year" }],
    });
    expect(burst?.[3]).toEqual({
      event_name: "template_substitutions_prefix",
      prefix: "freeTrial",
    });
    expect(burst?.[4]).toEqual({
      event_name: "paywall_open",
      paywall_id: "208540",
      paywall_identifier: "plus_upgrade",
    });
  });

  it("sends no prices for a slot the catalogue cannot price", () => {
    // The paywall hears about the slot but gets no variables for it, exactly as
    // it would on a device whose store had nothing for that identifier.
    renderEditor(<SurfaceEditor source={source} surface={live} samples={{}} />);
    const host = hostOf(preview());
    host.ping();
    const [burst] = host.sent();
    expect(burst?.[0]).toMatchObject({ variables: { products: [{ annual: {} }] } });
  });

  it("previews a scheduled reminder on the picked device, as the app the host names", async () => {
    renderEditor(
      <SurfaceEditor source={{ ...source, app: { name: "Pulse" } }} surface={live} samples={{}} />,
    );
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "pixel-10" } });
    const [, dark] = within(screen.getByRole("group", { name: "Theme" })).getAllByRole("button");
    if (!dark) throw new Error("no dark theme button");
    fireEvent.click(dark);
    const target = preview().contentWindow;
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            direction: "from_paywall",
            payload: {
              events: [
                {
                  event_name: "schedule_notification",
                  id: "plus_upgrade_TRIAL_STARTED",
                  type: "TRIAL_STARTED",
                  title: "Your trial ends tomorrow",
                  body: "Keep Plus, or cancel in Settings.",
                  delay: 6 * 24 * 60 * 60 * 1000,
                },
              ],
            },
          }),
          source: target,
        }),
      );
    });

    const card = await screen.findByTestId("notification-preview");
    expect(card.querySelector("[data-platform]")?.getAttribute("data-platform")).toBe("Android");
    expect(card.style.width).toBe("412px");
    expect(screen.getByTestId("notification-icon-fallback").textContent).toBe("P");
    expect(screen.getByText("· in 6 days")).toBeDefined();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
  });

  it("switches theme and locale by re-sending device variables, not by reloading", () => {
    renderEditor(
      <SurfaceEditor source={source} surface={{ ...live, locales: ["en", "de"] }} samples={{}} />,
    );
    const frame = preview();
    const host = hostOf(frame);
    host.ping();

    const [, dark] = within(screen.getByRole("group", { name: "Theme" })).getAllByRole("button");
    if (!dark) throw new Error("no dark theme button");
    fireEvent.click(dark);
    fireEvent.change(screen.getByLabelText("Locale"), { target: { value: "de" } });

    expect(screen.getAllByTitle("plus-upgrade preview")).toHaveLength(1);
    const updates = host.sent().slice(1);
    expect(updates.map((events) => events.map((event) => event.event_name))).toEqual([
      ["template_variables"],
      ["template_variables"],
    ]);
    expect(updates[1]?.[0]).toMatchObject({
      variables: {
        device: { interfaceStyle: "Dark", deviceLocale: "de", deviceLanguageCode: "de" },
      },
    });
  });

  it("seeds a reloaded preview with the attributes the paywall wrote, until the surface changes", () => {
    const view = renderEditor(
      <SurfaceEditor
        source={source}
        surface={live}
        samples={{ user: { firstName: "Ada", plan: "free" } }}
      />,
    );
    const frame = preview();
    const host = hostOf(frame);
    host.ping();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            direction: "from_paywall",
            payload: {
              events: [
                {
                  event_name: "user_attribute_updated",
                  attributes: [
                    { key: "onboarding_focus", value: "sleep" },
                    { key: "plan", value: "pro" },
                  ],
                },
              ],
            },
          }),
          source: frame.contentWindow,
        }),
      );
    });
    expect(host.sent()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Reload preview" }));
    const reloaded = preview();
    expect(reloaded).not.toBe(frame);
    const again = hostOf(reloaded);
    again.ping();
    expect(again.sent()[0]?.[0]).toMatchObject({
      variables: { user: { firstName: "Ada", plan: "pro", onboarding_focus: "sleep" } },
    });

    view.rerender(
      <StudioHostProvider mode="local" home={{ href: "/", navigate: () => {} }}>
        <SurfaceEditor
          source={source}
          surface={pushed}
          samples={{ user: { firstName: "Ada", plan: "free" } }}
        />
      </StudioHostProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload preview" }));
    const other = hostOf(preview());
    other.ping();
    const [variables] = other.sent()[0] ?? [];
    expect(variables).toMatchObject({ variables: { user: { plan: "free" } } });
    expect(JSON.stringify(variables)).not.toContain("onboarding_focus");
  });

  it("lists written keys in Variables, adds a key the paywall gets at once, and clears the written ones", () => {
    const byLabel: StudioSource = {
      ...source,
      previewUrl: snapshotPreviewUrl((surface) => `https://cdn.test/${surface.label}.html`),
    };
    const view = renderEditor(
      <SurfaceEditor source={byLabel} surface={live} samples={{ user: { firstName: "Ada" } }} />,
    );
    const frame = preview();
    const host = hostOf(frame);
    host.ping();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            direction: "from_paywall",
            payload: {
              events: [
                {
                  event_name: "user_attribute_updated",
                  attributes: [{ key: "onboarding_focus", value: "sleep" }],
                },
              ],
            },
          }),
          source: frame.contentWindow,
        }),
      );
    });

    view.rerender(
      <StudioHostProvider mode="local" home={{ href: "/", navigate: () => {} }}>
        <SurfaceEditor
          source={byLabel}
          surface={{ ...live }}
          samples={{ user: { firstName: "Ada" } }}
        />
      </StudioHostProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Variables/ }));
    fireEvent.click(screen.getByRole("button", { name: /^User/ }));
    expect(
      (screen.getByRole("textbox", { name: "user.onboarding_focus" }) as HTMLInputElement).value,
    ).toBe("sleep");
    expect(screen.getByText("Written by the paywall")).toBeTruthy();

    fireEvent.change(screen.getByRole("textbox", { name: "New attribute key" }), {
      target: { value: "sessions" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "New attribute value" }), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText("Added here")).toBeTruthy();
    expect(host.sent().at(-1)?.[0]).toMatchObject({
      variables: { user: { sessions: 4 } },
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear written" }));
    expect(screen.queryByRole("textbox", { name: "user.onboarding_focus" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reload preview" }));
    const again = hostOf(preview());
    again.ping();
    const [variables] = again.sent()[0] ?? [];
    expect(variables).toMatchObject({ variables: { user: { firstName: "Ada", sessions: 4 } } });
    expect(JSON.stringify(variables)).not.toContain("onboarding_focus");
  });

  it("sends a param added in the panel, keeps it across a reload, and Reset removes it", () => {
    renderEditor(<SurfaceEditor source={source} surface={live} samples={{}} />);
    const host = hostOf(preview());
    host.ping();
    fireEvent.click(screen.getByRole("button", { name: /^Variables/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Params/ }));

    const add = (key: string, value: string) => {
      fireEvent.change(screen.getByRole("textbox", { name: "New param key" }), {
        target: { value: key },
      });
      fireEvent.change(screen.getByRole("textbox", { name: "New param value" }), {
        target: { value },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
    };

    add("needed", "3");
    expect(screen.getByText("Added here")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Params\s*1 set/ })).toBeTruthy();
    expect(host.sent().at(-1)?.[0]).toMatchObject({
      event_name: "template_variables",
      variables: { params: { needed: 3, event_name: "campaign_trigger" } },
    });

    add("event_name", "level_up");
    expect(screen.getAllByRole("textbox", { name: "params.event_name" })).toHaveLength(1);
    expect(screen.getAllByText("Added here")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Reload preview" }));
    const again = hostOf(preview());
    again.ping();
    expect(again.sent()[0]?.[0]).toMatchObject({
      variables: { params: { needed: 3, event_name: "level_up" } },
    });

    fireEvent.click(screen.getByRole("button", { name: "Reset params.needed" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset params.event_name" }));
    expect(screen.queryByRole("textbox", { name: "params.needed" })).toBeNull();
    const [latest] = again.sent().at(-1) ?? [];
    expect(latest).toMatchObject({ variables: { params: { event_name: "campaign_trigger" } } });
    expect(JSON.stringify(latest)).not.toContain("needed");
  });

  it("lists only the locales the host knows", () => {
    renderEditor(<SurfaceEditor source={source} surface={live} samples={{}} />);
    expect(screen.queryByLabelText("Locale")).toBeNull();
  });

  it("flips trial eligibility through the prefix alone", () => {
    renderEditor(<SurfaceEditor source={source} surface={live} samples={{}} />);
    const host = hostOf(preview());
    host.ping();

    const trial = screen.getByRole("switch", { name: "Introductory offer" });
    expect(trial.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(trial);

    expect(host.sent().at(-1)).toEqual([
      { event_name: "template_substitutions_prefix", prefix: "freeTrial" },
    ]);
  });

  it("offers the other versions to compare against, named by the host", () => {
    renderEditor(<SurfaceEditor source={source} surface={live} samples={{}} />);
    fireEvent.click(screen.getByRole("button", { name: /compare/i }));
    expect(screen.getByText("Published snapshot")).toBeTruthy();
    expect(screen.queryByText("v12 · Live")).toBeNull();
    fireEvent.click(screen.getByText("v13"));

    expect(preview().src).toContain("v12.html");
    const compared = screen.getByTitle("v13 preview");
    expect(compared).toBeInstanceOf(HTMLIFrameElement);
    if (compared instanceof HTMLIFrameElement) expect(compared.src).toContain("v13.html");
  });

  it("offers the dashboard paywall a surface was rebuilt from, served as it is today", () => {
    const rebuilt: StudioSurface = {
      ...live,
      origin: { paywallId: "65920", url: "https://runtime.example/doc/abc" },
    };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [pushed, rebuilt] }}
        surface={rebuilt}
        samples={{}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /compare/i }));
    expect(screen.getByText("Rebuilt from")).toBeTruthy();
    fireEvent.click(screen.getByText("Original"));

    const compared = screen.getByTitle(`${rebuilt.id} original`);
    expect(compared).toBeInstanceOf(HTMLIFrameElement);
    if (compared instanceof HTMLIFrameElement) {
      expect(compared.src).toBe("https://runtime.example/doc/abc");
    }
  });

  it("opens on the device the URL names, and on the default for an unknown one", () => {
    const device = () => (screen.getByLabelText("Device") as HTMLSelectElement).value;
    for (const [asked, shown] of [
      ["pixel-10", "pixel-10"],
      ["responsive", "responsive"],
      ["nokia-3310", "iphone-17"],
    ]) {
      window.history.replaceState({}, "", `/paywall/${live.id}?device=${asked}`);
      const view = renderEditor(<SurfaceEditor source={source} surface={live} samples={{}} />);
      expect(device()).toBe(shown);
      view.unmount();
    }
    window.history.replaceState({}, "", "/");
  });

  it("opens straight onto the original when the URL asks for it", () => {
    const rebuilt: StudioSurface = {
      ...live,
      origin: { paywallId: "65920", url: "https://runtime.example/doc/abc" },
    };
    window.history.replaceState({}, "", `/paywall/${rebuilt.id}?compare=origin`);
    const view = renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [pushed, rebuilt] }}
        surface={rebuilt}
        samples={{}}
      />,
    );
    expect(screen.getByTitle(`${rebuilt.id} original`)).toBeInstanceOf(HTMLIFrameElement);
    view.unmount();

    window.history.replaceState({}, "", `/paywall/${live.id}?compare=origin`);
    renderEditor(<SurfaceEditor source={source} surface={live} samples={{}} />);
    expect(screen.queryByTitle(`${live.id} original`)).toBeNull();
    window.history.replaceState({}, "", "/");
  });

  describe("the original on the iPhone Duo", () => {
    const rebuiltWith = (
      safeArea: NonNullable<Extract<StudioSurface["origin"], { url: string }>["safeArea"]>,
    ): StudioSurface => ({
      ...live,
      origin: { paywallId: "65920", url: "https://runtime.example/doc/abc", safeArea },
    });
    const fill = {
      status: "read",
      mode: "fill",
      background: { light: "#0d0f12", dark: "#222222" },
    } as const;
    const openOriginal = (surface: StudioSurface, device: string) => {
      window.history.replaceState({}, "", `/paywall/${surface.id}?compare=origin&device=${device}`);
      return renderEditor(
        <SurfaceEditor
          source={{ ...source, surfaces: [pushed, surface] }}
          surface={surface}
          samples={{}}
        />,
      );
    };
    const boxOf = (surface: StudioSurface) =>
      screen
        .getByTitle(`${surface.id} original`)
        .closest<HTMLElement>('[data-testid="duo-safe-area"]');
    afterEach(() => window.history.replaceState({}, "", "/"));

    it("insets a FILL paywall below the camera strip and fills the strip with its background", () => {
      const surface = rebuiltWith(fill);
      openOriginal(surface, "iphone-duo-closed");
      const box = boxOf(surface);
      expect(box?.style.top).toBe("0px");
      expect(box?.style.left).toBe("0px");
      expect(box?.style.width).toBe("382px");
      expect(box?.style.height).toBe("678px");
      expect(box?.style.borderRadius).toBe("0px");
      expect(box?.parentElement?.style.background).toBe("rgb(13, 15, 18)");
      expect(
        screen.getByTitle(`${surface.id} preview`).closest('[data-testid="duo-safe-area"]'),
      ).toBeNull();
    });

    it("follows the strip from the top in portrait to the right in landscape on the open Duo", () => {
      const surface = rebuiltWith(fill);
      openOriginal(surface, "iphone-duo-open");
      expect(boxOf(surface)?.style.top).toBe("82px");
      expect(boxOf(surface)?.style.width).toBe("669px");
      expect(boxOf(surface)?.style.height).toBe("869px");
      fireEvent.click(screen.getByRole("button", { name: "Rotate device" }));
      expect(boxOf(surface)?.style.top).toBe("0px");
      expect(boxOf(surface)?.style.width).toBe("867px");
      expect(boxOf(surface)?.style.height).toBe("669px");
    });

    it("paints the strip black and rounds the corners that meet it for BLACK", () => {
      const surface = rebuiltWith({ ...fill, mode: "black" });
      openOriginal(surface, "iphone-duo-closed");
      expect(boxOf(surface)?.style.borderRadius).toBe("0 20px 20px 0");
      expect(boxOf(surface)?.parentElement?.style.background).toBe("rgb(0, 0, 0)");
    });

    it("leaves IGNORE, MANUAL, no setting and other devices full-bleed", () => {
      for (const [safeArea, device] of [
        [{ status: "read", mode: "ignore" }, "iphone-duo-closed"],
        [{ status: "read", mode: "manual" }, "iphone-duo-open"],
        [{ status: "read" }, "iphone-duo-closed"],
        [fill, "iphone-17"],
      ] as const) {
        const surface = rebuiltWith(safeArea);
        const view = openOriginal(surface, device);
        expect(boxOf(surface)).toBeNull();
        expect(screen.queryByTestId("stage-notice")).toBeNull();
        view.unmount();
      }
    });

    it("says so on a Duo preset when the dev server couldn't read the setting", () => {
      const surface = rebuiltWith({ status: "unreadable", reason: "couldn’t fetch it: HTTP 503" });
      const view = openOriginal(surface, "iphone-duo-closed");
      const notice = screen.getByTestId("stage-notice");
      expect(notice.textContent).toContain("Couldn’t read the iPhone Duo safe area");
      expect(notice.parentElement?.getAttribute("title")).toContain("HTTP 503");
      expect(boxOf(surface)).toBeNull();
      view.unmount();
      openOriginal(surface, "iphone-17");
      expect(screen.queryByTestId("stage-notice")).toBeNull();
    });
  });

  it("shows a native screen's simulator screenshot as the original, and offers nothing without one", () => {
    const shot: StudioSurface = {
      ...live,
      id: "update-required",
      origin: {
        path: "../App/UpdateRequiredView.swift",
        framework: "swiftui",
        screenshot: "original.png",
      },
    };
    window.history.replaceState({}, "", `/paywall/${shot.id}?compare=origin`);
    const view = renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [pushed, shot] }}
        surface={shot}
        samples={{}}
      />,
    );
    const image = screen.getByTitle(`${shot.id} original`);
    expect(image).toBeInstanceOf(HTMLImageElement);
    if (image instanceof HTMLImageElement) {
      expect(image.getAttribute("src")).toBe("/__studio/original/paywall/update-required");
      expect(image.getAttribute("alt")).toBe(`${shot.id} original`);
      fireEvent.error(image);
    }
    expect(screen.getByText(/screenshot is missing/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /compare/i }));
    expect(
      screen.getByText(/SwiftUI screen \.\.\/App\/UpdateRequiredView.swift, as captured/),
    ).toBeTruthy();
    view.unmount();

    const bare: StudioSurface = {
      ...live,
      id: "rate-us",
      origin: { path: "src/RateUs.tsx", framework: "react-native" },
    };
    window.history.replaceState({}, "", `/paywall/${bare.id}?compare=origin`);
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [pushed, bare] }}
        surface={bare}
        samples={{}}
      />,
    );
    expect(screen.queryByTitle(`${bare.id} original`)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /compare/i }));
    expect(screen.queryByText("Original")).toBeNull();
    window.history.replaceState({}, "", "/");
  });

  it("puts the host's own controls in the top bar and keeps standalone preview local", () => {
    renderEditor(
      <SurfaceEditor
        source={source}
        surface={live}
        samples={{}}
        actions={<button type="button">Version</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "Version" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open preview" })).toBeNull();
  });
});

describe("SurfaceEditor shipping a local surface", () => {
  const local: StudioSurface = {
    kind: "paywall",
    id: "plus-upgrade",
    routes: ["index"],
    locales: ["en"],
    products: {},
  };

  const shippable: StudioSource = {
    title: "chatgpt",
    surfaces: [local],
    actions: devServerActions,
    previewUrl: () => "/preview/paywall/plus-upgrade?transport=editor",
    standaloneUrl: () => "/paywall/plus-upgrade",
  };

  const stream = (steps: readonly string[], result: unknown) =>
    vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/__studio/status/")) {
        return { ok: true, json: async () => ({ paywallId: "208540", active: true }) } as Response;
      }
      const lines = [
        ...steps.flatMap((step) => [
          JSON.stringify({ step, state: "start" }),
          JSON.stringify({ step, state: "done" }),
        ]),
        JSON.stringify({ result }),
      ].join("\n");
      return {
        ok: true,
        body: new Response(lines).body,
        json: async () => result,
      } as Response;
    });

  const ship = async (label: string) => {
    const menu = screen.getByRole("button", { name: /push|publish|promote/i });
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(label, "i") }));
    await act(async () => {});
  };

  it("walks the steps a push takes and ends on the pushed version", async () => {
    vi.stubGlobal(
      "fetch",
      stream(["link", "build", "assets", "push"], { ok: true, version: 13, live: false }),
    );
    vi.useFakeTimers();

    renderEditor(<SurfaceEditor source={shippable} surface={local} samples={{}} />);
    await act(async () => {});
    await ship("push");

    expect(screen.getAllByText(/Push version|Build snapshot/).length).toBeGreaterThan(0);

    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    vi.useRealTimers();
  });

  it("marks the step that was running as failed and says why", async () => {
    vi.stubGlobal(
      "fetch",
      stream(["link", "build"], { ok: false, error: "products missing from the dashboard" }),
    );

    renderEditor(<SurfaceEditor source={shippable} surface={local} samples={{}} />);
    await act(async () => {});
    await ship("push");

    expect(screen.getByText(/products missing from the dashboard/)).toBeTruthy();
  });

  it("opens a phone-sized standalone preview in a sized window, a desktop one in a tab", async () => {
    const open = vi.fn(() => ({}) as Window);
    vi.stubGlobal("open", open);
    vi.stubGlobal("fetch", stream([], { ok: true, version: 1, live: false }));

    renderEditor(<SurfaceEditor source={shippable} surface={local} samples={{}} />);
    await act(async () => {});

    fireEvent.click(screen.getByLabelText("Open preview"));

    const [url, target, features] = open.mock.calls[0] as unknown as [string, string, string?];
    expect(url).toBe("/paywall/plus-upgrade");
    expect(target).toBe("superwall-preview");
    expect(String(features)).toMatch(/width=\d+/);
    expect(String(features)).toContain("resizable=no");
  });

  it("opens a desktop-sized preview in a plain tab", async () => {
    const open = vi.fn(() => ({}) as Window);
    vi.stubGlobal("open", open);
    vi.stubGlobal("fetch", stream([], { ok: true, version: 1, live: false }));

    renderEditor(<SurfaceEditor source={shippable} surface={local} samples={{}} />);
    await act(async () => {});

    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "desktop" } });
    fireEvent.click(screen.getByLabelText("Open preview"));

    const [url, target, features] = open.mock.calls.at(-1) as unknown as [string, string, string?];
    expect(url).toBe("/paywall/plus-upgrade");
    expect(target).toBe("_blank");
    expect(features).toBeUndefined();
  });

  it("falls back to a tab when the popup is blocked", async () => {
    const open = vi.fn(() => null);
    vi.stubGlobal("open", open);
    vi.stubGlobal("fetch", stream([], { ok: true, version: 1, live: false }));

    renderEditor(<SurfaceEditor source={shippable} surface={local} samples={{}} />);
    await act(async () => {});

    fireEvent.click(screen.getByLabelText("Open preview"));

    expect(open).toHaveBeenCalledTimes(2);
    const [, target] = open.mock.calls.at(-1) as unknown as [string, string];
    expect(target).toBe("_blank");
  });

  it("does nothing when the host offers no standalone url", async () => {
    const open = vi.fn(() => ({}) as Window);
    vi.stubGlobal("open", open);
    vi.stubGlobal("fetch", stream([], { ok: true, version: 1, live: false }));
    const { standaloneUrl: _omitted, ...hosted } = shippable;

    renderEditor(<SurfaceEditor source={hosted} surface={local} samples={{}} />);
    await act(async () => {});

    const opener = screen.queryByLabelText("Open preview");
    if (opener) fireEvent.click(opener);

    expect(open).not.toHaveBeenCalled();
  });
});

describe("SurfaceEditor's smaller states", () => {
  const local: StudioSurface = {
    kind: "paywall",
    id: "plus-upgrade",
    routes: ["index"],
    locales: [],
    products: {},
  };

  it("commits a responsive size on Enter, clamped to something renderable", async () => {
    renderEditor(
      <SurfaceEditor
        source={{ title: "chatgpt", surfaces: [local], previewUrl: () => "/preview" }}
        surface={local}
        samples={{}}
      />,
    );

    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "responsive" } });
    const width = screen.getByLabelText("Preview width");
    (width as HTMLInputElement).focus();
    fireEvent.change(width, { target: { value: "99999" } });
    fireEvent.keyDown(width, { key: "Enter" });

    expect((width as HTMLInputElement).value).toBe("3000");
  });

  it("resizes the responsive frame by dragging its edges, and only in responsive mode", async () => {
    class TestPointerEvent extends MouseEvent {
      pointerId: number;
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
        this.pointerType = init.pointerType ?? "mouse";
      }
    }
    vi.stubGlobal("PointerEvent", TestPointerEvent);
    renderEditor(
      <SurfaceEditor
        source={{ title: "chatgpt", surfaces: [local], previewUrl: () => "/preview" }}
        surface={local}
        samples={{}}
      />,
    );
    expect(screen.queryByTestId("resize-bottom-right")).toBeNull();

    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "responsive" } });
    const corner = screen.getByTestId("resize-bottom-right");
    corner.setPointerCapture = () => {};
    fireEvent.pointerDown(corner, { pointerId: 1, clientX: 0, clientY: 0, button: 0, buttons: 1 });
    fireEvent.pointerMove(corner, { pointerId: 1, clientX: 27, clientY: -52, buttons: 1 });
    fireEvent.pointerUp(corner, { pointerId: 1 });

    expect((screen.getByLabelText("Preview width") as HTMLInputElement).value).toBe("420");
    expect((screen.getByLabelText("Preview height") as HTMLInputElement).value).toBe("800");
  });

  it("shows a web-only paywall in Safari on the picked iPhone, reporting web", async () => {
    const web: StudioSurface = { ...live, platforms: ["web"] };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [web], previewUrl: () => "/preview" }}
        surface={web}
        samples={{}}
      />,
    );
    await act(async () => {});

    expect((screen.getByLabelText("Device") as HTMLSelectElement).value).toBe("iphone-17");
    const frame = screen.getByTestId("device-frame");
    expect(frame.style.width).toBe("402px");
    expect(frame.style.height).toBe("874px");
    expect(frame.getAttribute("data-browser")).toBe("phone");
    expect(screen.getByTestId("device-chrome")).toBeDefined();
    expect(screen.getByTestId("browser-bottom-bar")).toBeDefined();
    expect(preview().getAttribute("width")).toBe("402");
    expect(preview().getAttribute("height")).toBe(String(874 - 64 - 98));
    expect(screen.getByTestId("presentation-page").style.top).toBe("64px");
    expect(screen.queryByRole("status", { name: /In (app|browser)/ })).toBeNull();
    const host = hostOf(preview());
    host.ping();
    expect(host.sent()[0]?.[0]).toMatchObject({
      variables: { device: { platform: "web", deviceModel: "iPhone18,3" } },
    });
  });

  it("keeps a web-only paywall a bare viewport on Android, which has no Safari", async () => {
    const web: StudioSurface = { ...live, platforms: ["web"] };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [web], previewUrl: () => "/preview" }}
        surface={web}
        samples={{}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "pixel-10" } });
    await act(async () => {});

    expect(screen.queryByTestId("device-chrome")).toBeNull();
    expect(screen.getByTestId("device-frame").getAttribute("data-browser")).toBeNull();
    expect(preview().getAttribute("height")).toBe(String(915 - 24 - 104));
  });

  it("shows a web-only paywall under the Safari top bar on an iPad and a desktop", async () => {
    const web: StudioSurface = { ...live, platforms: ["web"] };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [web], previewUrl: () => "/preview" }}
        surface={web}
        samples={{}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "ipad-pro-11" } });
    await act(async () => {});
    expect(screen.getByTestId("browser-chrome-tablet")).toBeDefined();
    expect(screen.getByTestId("presentation-page").style.top).toBe("90px");
    expect(preview().getAttribute("height")).toBe(String(1194 - 24 - 66));

    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "desktop" } });
    await act(async () => {});
    expect(screen.getByTestId("browser-chrome-desktop")).toBeDefined();
    expect(screen.getByTestId("presentation-page").style.top).toBe("52px");
    expect(preview().getAttribute("height")).toBe(String(900 - 52));
  });

  it("previews a paywall that also targets web as the web host on the desktop, and natively on a phone", async () => {
    const everywhere: StudioSurface = { ...live, platforms: ["ios", "android", "web"] };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [everywhere], previewUrl: () => "/preview" }}
        surface={everywhere}
        samples={{}}
      />,
    );
    await act(async () => {});
    const phone = hostOf(preview());
    phone.ping();
    expect(phone.sent()[0]?.[0]).toMatchObject({
      variables: { device: { platform: "iOS", deviceModel: "iPhone18,3" } },
    });
    expect(screen.getByTestId("device-frame").getAttribute("data-browser")).toBeNull();

    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "desktop" } });
    await act(async () => {});
    expect(screen.getByTestId("browser-chrome-desktop")).toBeDefined();
    expect(preview().getAttribute("height")).toBe(String(900 - 52));
    const host = hostOf(preview());
    host.ping();
    const sent = host.sent().at(-1)?.[0];
    expect(sent).toMatchObject({ variables: { device: { platform: "web" } } });
    expect(sent).not.toMatchObject({ variables: { device: { interfaceType: "mac" } } });
    expect(sent).not.toMatchObject({ variables: { device: { deviceModel: "Mac" } } });
  });

  it("moves the preview into Safari when the paywall teleports, and back when it returns", async () => {
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [live], previewUrl: () => "/preview" }}
        surface={live}
        samples={{}}
      />,
    );
    await act(async () => {});
    const frame = preview();
    const send = (events: Record<string, unknown>[]) =>
      act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({ version: 1, direction: "from_paywall", payload: { events } }),
            source: frame.contentWindow,
          }),
        );
      });
    const view = (page_name: string, flow_position: number, type = "forward") => ({
      event_name: "page_view",
      type,
      page_name,
      page_node_id: page_name,
      navigation_node_id: "nav",
      flow_position,
    });

    expect(screen.getByTestId("device-frame").getAttribute("data-browser")).toBeNull();

    await send([
      view("index", 0, "entry"),
      { event_name: "open_url_external", url: "http://localhost/?sw_nav=plan", teleport: true },
      view("plan", 1),
    ]);
    expect(await screen.findByText("Teleported to the browser")).toBeDefined();
    expect(screen.queryByText("In browser")).toBeNull();
    await switched();
    expect(screen.getByTestId("device-frame").getAttribute("data-browser")).toBe("phone");
    expect(screen.getByTestId("browser-bottom-bar")).toBeDefined();
    expect(screen.getAllByTitle("plus-upgrade preview")).toEqual([frame]);
    expect(frame.getAttribute("height")).toBe(String(874 - 64 - 98));

    await send([view("index", 0, "back")]);
    expect(await screen.findByText("Back in the app")).toBeDefined();
    expect(screen.queryByText("In app")).toBeNull();
    await switched();
    expect(screen.getByTestId("device-frame").getAttribute("data-browser")).toBeNull();
    expect(frame.getAttribute("height")).toBe("874");
  });

  it.each([true, false])(
    "quotes the store purchase with introductory eligibility %s",
    async (eligible) => {
      renderEditor(
        <SurfaceEditor
          source={source}
          surface={live}
          samples={{ products: { pro_5999_year: { price: "$59.99", trialPeriodDays: 7 } } }}
        />,
      );
      const frame = preview();
      const host = hostOf(frame);
      host.ping();
      const trial = screen.getByRole("switch", { name: "Introductory offer" });
      expect(trial.getAttribute("aria-checked")).toBe("true");
      if (!eligible) fireEvent.click(trial);
      const events = [
        { event_name: "purchase", product: "annual", product_identifier: "pro_5999_year" },
      ];
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({ version: 1, direction: "from_paywall", payload: { events } }),
            source: frame.contentWindow,
          }),
        );
      });
      const sheet = within(await screen.findByTestId("purchase-sheet"));
      expect(sheet.getByText("$59.99")).toBeDefined();
      expect(sheet.queryByText("1-week free trial") !== null).toBe(eligible);
      expect(sheet.queryByText(/^Starting (?!today)/) !== null).toBe(eligible);
    },
  );

  it("opens a purchase as a sheet in the pane and answers the paywall from it", async () => {
    const stripe: StudioSurface = {
      ...live,
      products: { annual: "stripe|test:price_1Pro" },
      checkout: "applePay",
    };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [stripe], previewUrl: () => "/preview" }}
        surface={stripe}
        samples={{}}
      />,
    );
    await act(async () => {});
    const frame = preview();
    const host = hostOf(frame);
    const send = (events: Record<string, unknown>[]) =>
      act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({ version: 1, direction: "from_paywall", payload: { events } }),
            source: frame.contentWindow,
          }),
        );
      });
    const buy = {
      event_name: "purchase",
      product: "annual",
      product_identifier: "stripe|test:price_1Pro",
    };
    const replies = () =>
      host
        .sent()
        .flat()
        .map((event) => event.event_name);

    await send([buy]);
    expect(screen.queryByTestId("purchase-sheet")).toBeNull();
    expect(screen.getByTestId("device-screen").className).not.toContain("sw-switch");
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Complete" })));
    expect(replies()).toContain("transaction_complete");

    await send([{ event_name: "open_url_external", url: "http://x/", teleport: true }, buy]);
    expect(screen.getByTestId("purchase-sheet").dataset.sheet).toBe("applePay");

    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "pixel-10" } });
    await act(async () => {});
    expect(screen.getByTestId("purchase-sheet").dataset.state).toBe("closed");
    expect(replies()).toContain("transaction_abandon");
  });

  it("warns on a Stripe purchase in each payment-domain state picked under Variables › App", async () => {
    const stripe: StudioSurface = {
      ...live,
      platforms: ["web"],
      products: { annual: "stripe|test:price_1Pro" },
      checkout: "applePay",
    };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [stripe], previewUrl: () => "/preview" }}
        surface={stripe}
        samples={{ paymentDomains: { stripe: "configured", domains: [] } }}
      />,
    );
    await act(async () => {});
    const frame = preview();
    hostOf(frame).ping();
    fireEvent.click(screen.getByRole("button", { name: "Variables" }));
    fireEvent.click(screen.getByRole("button", { name: /^App/ }));
    expect(screen.getByText(/payment domains/)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "app.paymentDomains" }), {
      target: { value: "missing" },
    });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            direction: "from_paywall",
            payload: {
              events: [
                {
                  event_name: "purchase",
                  product: "annual",
                  product_identifier: "stripe|test:price_1Pro",
                },
              ],
            },
          }),
          source: frame.contentWindow,
        }),
      );
    });
    expect(
      await screen.findByText(/Not set up as a Stripe payment domain: app\.superwall\.app/),
    ).toBeTruthy();
  });

  it("shows Apple Pay on by default, as the sheet picker reads it, and off leaves the purchase to a toast", async () => {
    const stripe: StudioSurface = {
      ...live,
      platforms: ["web"],
      products: { annual: "stripe|test:price_1Pro" },
      checkout: "applePay",
    };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [stripe], previewUrl: () => "/preview" }}
        surface={stripe}
        samples={{}}
      />,
    );
    await act(async () => {});
    const frame = preview();
    const host = hostOf(frame);
    const buy = () =>
      act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({
              version: 1,
              direction: "from_paywall",
              payload: {
                events: [
                  {
                    event_name: "purchase",
                    product: "annual",
                    product_identifier: "stripe|test:price_1Pro",
                  },
                ],
              },
            }),
            source: frame.contentWindow,
          }),
        );
      });
    const sheet = () => screen.getByTestId("purchase-sheet").dataset.sheet;
    const applePaySent = () =>
      host
        .sent()
        .flat()
        .map((event) => JSON.stringify(event).match(/"isApplePayAvailable":(true|false)/)?.[1])
        .filter((value) => value !== undefined)
        .at(-1);

    host.ping();
    fireEvent.click(screen.getByRole("button", { name: "Variables" }));
    fireEvent.click(screen.getByRole("button", { name: /^Device/ }));
    const applePay = screen.getByRole("switch", { name: "device.isApplePayAvailable" });
    expect(applePay.getAttribute("aria-checked")).toBe("true");
    expect(applePaySent()).toBe("true");
    await buy();
    expect(sheet()).toBe("applePay");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Close" })));

    fireEvent.click(applePay);
    expect(applePay.getAttribute("aria-checked")).toBe("false");
    await act(async () => {});
    expect(applePaySent()).toBe("false");
    await buy();
    expect(screen.queryByTestId("purchase-sheet")?.dataset.state).not.toBe("open");
    expect(await screen.findByRole("button", { name: "Complete" })).toBeDefined();
  });

  it("fails a Stripe purchase on Android from the toast, with no sheet and no switch under the device", async () => {
    const stripe: StudioSurface = { ...live, products: { annual: "stripe|test:price_1Pro" } };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [stripe], previewUrl: () => "/preview" }}
        surface={stripe}
        samples={{}}
      />,
    );
    await act(async () => {});
    expect(screen.queryByRole("switch", { name: "Payment fails" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "pixel-10" } });
    await act(async () => {});
    const frame = preview();
    const host = hostOf(frame);

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            direction: "from_paywall",
            payload: {
              events: [
                {
                  event_name: "purchase",
                  product: "annual",
                  product_identifier: "stripe|test:price_1Pro",
                },
              ],
            },
          }),
          source: frame.contentWindow,
        }),
      );
    });
    expect(screen.queryByTestId("purchase-sheet")).toBeNull();
    const fail = await screen.findByRole("button", { name: "Fail" });
    await act(async () => fireEvent.click(fail));
    const replies = host
      .sent()
      .flat()
      .map((event) => event.event_name);
    expect(replies).toContain("transaction_fail");
    expect(replies).not.toContain("transaction_complete");
  });

  it("reloads a teleported preview in the app when the device changes", async () => {
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [live], previewUrl: () => "/preview" }}
        surface={live}
        samples={{}}
      />,
    );
    await act(async () => {});
    const teleported = preview();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            direction: "from_paywall",
            payload: {
              events: [{ event_name: "open_url_external", url: "http://x/", teleport: true }],
            },
          }),
          source: teleported.contentWindow,
        }),
      );
    });
    await switched();
    expect(screen.getByTestId("device-frame").getAttribute("data-browser")).toBe("phone");

    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "pixel-10" } });
    await act(async () => {});
    expect(screen.getByTestId("device-frame").getAttribute("data-browser")).toBeNull();
    expect(screen.getAllByTitle("plus-upgrade preview").length).toBe(2);

    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "desktop" } });
    await act(async () => {});
    expect(screen.getByTestId("device-frame").getAttribute("data-browser")).toBeNull();
  });

  it("keeps the preview running when the device changes in the app", async () => {
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [live], previewUrl: () => "/preview" }}
        surface={live}
        samples={{}}
      />,
    );
    await act(async () => {});
    const frame = preview();
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "pixel-10" } });
    await act(async () => {});
    expect(screen.getAllByTitle("plus-upgrade preview")).toEqual([frame]);
  });

  it("opens an iPad teleport under the Safari top bar, dropping the sheet", async () => {
    const sheet: StudioSurface = {
      ...live,
      presentation: { style: "drawer", height: 50, cornerRadius: 24 },
    };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [sheet], previewUrl: () => "/preview" }}
        surface={sheet}
        samples={{}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "ipad-pro-11" } });
    await act(async () => {});
    expect(screen.getByTestId("presentation-backdrop")).toBeDefined();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            direction: "from_paywall",
            payload: {
              events: [{ event_name: "open_url_external", url: "http://x/", teleport: true }],
            },
          }),
          source: preview().contentWindow,
        }),
      );
    });
    await switched();
    expect(screen.queryByTestId("presentation-backdrop")).toBeNull();
    expect(screen.getByTestId("browser-chrome-tablet")).toBeDefined();
    expect(screen.getByTestId("presentation-page").style.top).toBe("90px");
  });

  it("opens a Responsive teleport full screen, and the sheet again on the way back", async () => {
    const sheet: StudioSurface = {
      ...live,
      presentation: { style: "drawer", height: 50, cornerRadius: 24 },
    };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [sheet], previewUrl: () => "/preview" }}
        surface={sheet}
        samples={{}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "responsive" } });
    await act(async () => {});
    const send = (events: unknown[]) =>
      act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({ version: 1, direction: "from_paywall", payload: { events } }),
            source: preview().contentWindow,
          }),
        );
      });
    expect(screen.getByTestId("presentation-backdrop")).toBeDefined();
    const view = (page_name: string, flow_position: number, type: string) => ({
      event_name: "page_view",
      type,
      page_name,
      page_node_id: page_name,
      navigation_node_id: "nav",
      flow_position,
    });

    await send([
      view("index", 0, "entry"),
      { event_name: "open_url_external", url: "http://x/", teleport: true },
      view("plan", 1, "forward"),
    ]);
    expect(screen.queryByTestId("presentation-backdrop")).toBeNull();
    expect(screen.getByTestId("presentation-page").style.top).toBe("0px");

    await send([view("index", 0, "back")]);
    expect(screen.getByTestId("presentation-backdrop")).toBeDefined();
  });

  it("hands a comparison that targets web the web host on the desktop, beside a native-only paywall", async () => {
    const native: StudioSurface = { ...live, platforms: ["ios"] };
    const everywhere: StudioSurface = { ...pushed, platforms: ["ios", "web"] };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [native, everywhere], previewUrl: () => "/preview" }}
        surface={native}
        samples={{}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Device"), { target: { value: "desktop" } });
    fireEvent.click(screen.getByRole("button", { name: /compare/i }));
    fireEvent.click(screen.getByText(everywhere.label ?? everywhere.id));
    await act(async () => {});

    const [compared, primary] = screen.getAllByTestId("device-frame");
    expect(compared?.getAttribute("data-browser")).toBe("desktop");
    expect(primary?.getAttribute("data-browser")).toBeNull();
    const [comparedFrame, primaryFrame] = screen.getAllByTitle(/preview/);
    if (
      !(comparedFrame instanceof HTMLIFrameElement) ||
      !(primaryFrame instanceof HTMLIFrameElement)
    )
      throw new Error("expected two preview iframes");
    const comparedHost = hostOf(comparedFrame);
    comparedHost.ping();
    expect(comparedHost.sent().at(-1)?.[0]).toMatchObject({
      variables: { device: { platform: "web" } },
    });
    const primaryHost = hostOf(primaryFrame);
    primaryHost.ping();
    expect(primaryHost.sent().at(-1)?.[0]).toMatchObject({
      variables: { device: { platform: "iOS", interfaceType: "mac" } },
    });
  });

  it("keeps a native comparison in the app beside a web-only paywall", async () => {
    const web: StudioSurface = { ...live, platforms: ["web"] };
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [pushed, web], previewUrl: () => "/preview" }}
        surface={web}
        samples={{}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /compare/i }));
    fireEvent.click(screen.getByText("v13"));
    await act(async () => {});

    const [compared, primary] = screen.getAllByTestId("device-frame");
    expect(compared?.getAttribute("data-browser")).toBeNull();
    expect(primary?.getAttribute("data-browser")).toBe("phone");
  });

  it("forgets the comparison's teleport when the paywall it compares changes", async () => {
    const first: StudioSurface = {
      ...live,
      origin: { paywallId: "65920", url: "https://runtime.example/doc/abc" },
    };
    const second: StudioSurface = { ...first, id: "other", label: "Other" };
    window.history.replaceState({}, "", `/paywall/${first.id}?compare=origin`);
    const editor = (surface: StudioSurface) => (
      <StudioHostProvider mode="local" home={{ href: "/", navigate: () => {} }}>
        <SurfaceEditor
          source={{ ...source, surfaces: [first, second], previewUrl: (s) => `/preview/${s.id}` }}
          surface={surface}
          samples={{}}
        />
      </StudioHostProvider>
    );
    const view = render(editor(first));
    await act(async () => {});
    const original = screen.getByTitle(`${first.id} original`);
    if (!(original instanceof HTMLIFrameElement)) throw new Error("no original frame");
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            version: 1,
            direction: "from_paywall",
            payload: {
              events: [{ event_name: "open_url_external", url: "http://x/", teleport: true }],
            },
          }),
          source: original.contentWindow,
        }),
      );
    });
    await switched();
    expect(screen.getAllByTestId("device-frame")[0]?.getAttribute("data-browser")).toBe("phone");

    view.rerender(editor(second));
    await act(async () => {});
    for (const frame of screen.getAllByTestId("device-frame"))
      expect(frame.getAttribute("data-browser")).toBeNull();
  });

  it("puts zoom in the toolbar: step buttons, and the percentage fits", async () => {
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [live], previewUrl: () => "/preview" }}
        surface={live}
        samples={{}}
      />,
    );
    await act(async () => {});
    const fitButton = () => screen.getByRole("button", { name: "Fit to view" });
    expect(fitButton().getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(fitButton().getAttribute("aria-pressed")).toBe("false");
    expect(fitButton().textContent).toMatch(/\d+%/);

    fireEvent.click(fitButton());
    expect(fitButton().getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Fit" })).toBeNull();
  });

  it("keeps the phone's own chrome for a native paywall", async () => {
    renderEditor(
      <SurfaceEditor
        source={{ ...source, surfaces: [live], previewUrl: () => "/preview" }}
        surface={live}
        samples={{}}
      />,
    );
    await act(async () => {});
    expect(screen.getByTestId("device-chrome")).toBeDefined();
  });

  it("says why it cannot list the pushed versions to compare against", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (input: unknown) =>
          ({
            ok: true,
            json: async () =>
              String(input).startsWith("/__studio/status/")
                ? { paywallId: "208540", unreachable: "not logged in" }
                : {},
          }) as Response,
      ),
    );

    renderEditor(
      <SurfaceEditor
        source={{
          title: "chatgpt",
          surfaces: [local],
          actions: devServerActions,
          previewUrl: () => "/preview",
        }}
        surface={local}
        samples={{}}
      />,
    );
    await act(async () => {});

    fireEvent.click(screen.getByRole("button", { name: /compare/i }));

    expect(screen.getByRole("status").textContent).toContain(
      "Couldn’t read the pushed versions — not logged in",
    );
    expect(screen.queryByText(/live/i)).toBeNull();
  });
});

describe("SurfaceEditor promoting and rolling back", () => {
  const local: StudioSurface = {
    kind: "paywall",
    id: "plus-upgrade",
    routes: ["index"],
    locales: ["en"],
    products: {},
  };

  const versions = [
    { version: 13, url: "https://cdn.test/13.html", live: false },
    { version: 12, url: "https://cdn.test/12.html", live: true },
    { version: 11, url: "https://cdn.test/11.html", live: false },
  ];

  const devServer = (result: unknown) =>
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/__studio/status/")) {
        return { ok: true, json: async () => ({ paywallId: "208540", versions }) } as Response;
      }
      void init;
      const lines = [
        JSON.stringify({ step: "link", state: "done" }),
        JSON.stringify({ step: "promote", state: "done" }),
        JSON.stringify({ result }),
      ].join("\n");
      return { ok: true, body: new Response(lines).body, json: async () => result } as Response;
    });

  const actionBodies = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls
      .filter(([input]) => String(input).includes("/__studio/action"))
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);

  const shippable: StudioSource = {
    title: "chatgpt",
    surfaces: [local],
    actions: devServerActions,
    previewUrl: () => "/preview/paywall/plus-upgrade?transport=editor",
  };

  it("promotes the latest push by default, sending no version so every platform takes its own", async () => {
    const fetchMock = devServer({ ok: true, version: 13, live: true });
    vi.stubGlobal("fetch", fetchMock);
    renderEditor(<SurfaceEditor source={shippable} surface={local} samples={{}} />);
    await act(async () => {});

    fireEvent.click(screen.getByRole("button", { name: "Choose action" }));
    expect(screen.getByText("Make v13 live, replacing v12")).toBeDefined();
    fireEvent.click(screen.getByText("Promote"));
    fireEvent.click(screen.getByRole("button", { name: "Promote" }));
    await act(async () => {});

    expect(actionBodies(fetchMock)).toEqual([
      { action: "promote", kind: "paywall", id: "plus-upgrade" },
    ]);
  });

  it("rolls back to a picked older version, and sends exactly that version", async () => {
    const fetchMock = devServer({ ok: true, version: 11, live: true });
    vi.stubGlobal("fetch", fetchMock);
    renderEditor(<SurfaceEditor source={shippable} surface={local} samples={{}} />);
    await act(async () => {});

    fireEvent.click(screen.getByRole("button", { name: "Version" }));
    fireEvent.click(screen.getByText("v11"));
    const button = screen.getByRole("button", { name: "Roll back" });
    fireEvent.click(button);
    await act(async () => {});

    expect(actionBodies(fetchMock)).toEqual([
      { action: "promote", version: 11, kind: "paywall", id: "plus-upgrade" },
    ]);
    expect(screen.getByText("Roll back complete")).toBeDefined();
  });

  it("forgets the pick when the surface changes", async () => {
    vi.stubGlobal("fetch", devServer({ ok: true, version: 11, live: true }));
    const other: StudioSurface = { ...local, id: "win-back" };
    const view = renderEditor(
      <SurfaceEditor
        source={{ ...shippable, surfaces: [local, other] }}
        surface={local}
        samples={{}}
      />,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Version" }));
    fireEvent.click(screen.getByText("v11"));
    expect(screen.getByRole("button", { name: "Roll back" })).toBeDefined();

    view.rerender(
      <StudioHostProvider mode="local" home={{ href: "/", navigate: () => {} }}>
        <SurfaceEditor
          source={{ ...shippable, surfaces: [local, other] }}
          surface={other}
          samples={{}}
        />
      </StudioHostProvider>,
    );
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Promote" })).toBeDefined();
  });

  describe("hosted by the dashboard", () => {
    const olderSurface: StudioSurface = { ...live, label: "v11", version: 11 };
    const liveSurface: StudioSurface = { ...live, version: 12 };
    const newerSurface: StudioSurface = { ...pushed, version: 13 };

    const pick = vi.fn();
    const hosted = (run: ReturnType<typeof vi.fn>): StudioSource => ({
      ...source,
      surfaces: [newerSurface, liveSurface, olderSurface],
      actions: {
        offered: ["promote"],
        run,
        status: async () => ({ paywallId: "208540", versions }),
        pick,
      },
    });

    it("offers Roll back on a version older than the live one, and runs it with that version", async () => {
      const run = vi.fn(async () => ({ ok: true as const, version: 11, live: true }));
      renderEditor(<SurfaceEditor source={hosted(run)} surface={olderSurface} samples={{}} />);
      await act(async () => {});

      expect(screen.queryByRole("button", { name: "Choose action" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Push" })).toBeNull();
      const picker = screen.getByRole("button", { name: "Version" });
      expect(picker.textContent).toBe("v11");
      fireEvent.click(picker);
      fireEvent.click(screen.getByText("v13"));
      expect(pick).toHaveBeenCalledWith(13);
      fireEvent.click(screen.getByRole("button", { name: "Roll back" }));
      await act(async () => {});

      expect(run).toHaveBeenCalledWith(
        olderSurface,
        { action: "promote", version: 11 },
        expect.any(Function),
      );
    });

    it("offers Promote on a version newer than the live one", async () => {
      const run = vi.fn(async () => ({ ok: true as const, version: 13, live: true }));
      renderEditor(<SurfaceEditor source={hosted(run)} surface={newerSurface} samples={{}} />);
      await act(async () => {});

      fireEvent.click(screen.getByRole("button", { name: "Promote" }));
      await act(async () => {});
      expect(run).toHaveBeenCalledWith(
        newerSurface,
        { action: "promote", version: 13 },
        expect.any(Function),
      );
    });

    it("refuses to promote the version that is already live", async () => {
      const run = vi.fn();
      renderEditor(<SurfaceEditor source={hosted(run)} surface={liveSurface} samples={{}} />);
      await act(async () => {});

      const button = screen.getByRole("button", { name: "Promote" });
      expect(button.hasAttribute("disabled")).toBe(true);
      fireEvent.click(button);
      expect(run).not.toHaveBeenCalled();
    });

    it("shows the host's failure in the panel", async () => {
      const run = vi.fn(async () => ({ ok: false as const, error: "paywalls:write is missing" }));
      renderEditor(<SurfaceEditor source={hosted(run)} surface={olderSurface} samples={{}} />);
      await act(async () => {});

      fireEvent.click(screen.getByRole("button", { name: "Roll back" }));
      await act(async () => {});
      expect(screen.getByText("Roll back failed")).toBeDefined();
      expect(screen.getByRole("alert").textContent).toBe("paywalls:write is missing");
    });
  });
});

describe("SurfaceEditor's Products popup", () => {
  const twoSlots: StudioSurface = {
    kind: "paywall",
    id: "plus-upgrade",
    routes: ["index"],
    locales: [],
    products: { annual: "pro_year", monthly: "pro_month" },
  };
  const priced = {
    price: "$59.99",
    rawPrice: 59.99,
    period: "year",
    periodly: "yearly",
    periodCount: 1,
    currencyCode: "USD",
    currencySymbol: "$",
  };
  const editor = (
    surface: StudioSurface,
    samples: React.ComponentProps<typeof SurfaceEditor>["samples"],
    samplesPending = false,
  ) =>
    renderEditor(
      <SurfaceEditor
        source={{ title: "chatgpt", surfaces: [surface], previewUrl: () => "/preview" }}
        surface={surface}
        samples={samples}
        samplesPending={samplesPending}
      />,
    );

  it("counts the slots on the button and lists them in a popup, not the side panel", () => {
    editor(twoSlots, { products: { pro_year: priced, pro_month: { ...priced, period: "month" } } });

    const button = screen.getByRole("button", { name: "Products, 2" });
    fireEvent.click(button);

    const popup = within(screen.getByRole("dialog", { name: "Products" }));
    expect(popup.getAllByRole("region").map((slot) => slot.getAttribute("aria-label"))).toEqual([
      "annual",
      "monthly",
    ]);
    expect(popup.getByText("$59.99 / year")).toBeDefined();
    expect(screen.getByRole("complementary", { hidden: true }).getAttribute("aria-hidden")).toBe(
      "true",
    );
  });

  it("flags a missing product on the button", () => {
    editor(twoSlots, { products: { pro_year: priced } });

    fireEvent.click(screen.getByRole("button", { name: "View anyway" }));
    fireEvent.click(screen.getByRole("button", { name: "Products, 1 missing" }));
    expect(
      within(screen.getByRole("dialog", { name: "Products" })).getByText("Not in Superwall"),
    ).toBeDefined();
  });

  it("shows slots as checking only while the samples load", () => {
    editor(twoSlots, {}, true);

    fireEvent.click(screen.getByRole("button", { name: "Products, 2" }));
    expect(screen.getAllByText("Checking…")).toHaveLength(2);
  });
});
