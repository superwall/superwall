import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostState, recordingDelegate, type HostState } from "@superwall/host";
import {
  DeviceFrame,
  DevicePlaceholder,
  pageColorOf,
  SHEET_CLOSE_MS,
  SWITCH_MS,
} from "../../../src/components/preview/DeviceFrame";
import { deviceById } from "../../../src/lib/devices";
import { createPurchaseSheetStore } from "../../../src/lib/purchaseSheet";
import type { PreviewPlace } from "../../../src/lib/teleport";

/**
 * The double-buffer contract: a src change loads a second, hidden iframe
 * while the current one stays visible; after the new frame loads (plus the
 * paint grace period) the old frame is dropped — no white flash. Every frame
 * is hosted from the moment it mounts, so the paywall's ping is answered
 * whichever generation sends it.
 */

const device = deviceById("iphone-17");

const initialState = createHostState({
  paywallId: "1",
  paywallIdentifier: "plus",
  device: { platform: "iOS" },
});

const Harness = ({
  src,
  reloadKey = 0,
  hostState = initialState,
}: {
  src: string;
  reloadKey?: number;
  hostState?: HostState;
}) => {
  return (
    <div>
      <DeviceFrame
        width={device.width}
        height={device.height}
        title="preview"
        src={src}
        hostState={hostState}
        delegate={recordingDelegate()}
        reloadKey={reloadKey}
      />
    </div>
  );
};

const frames = () => screen.getAllByTitle("preview");

const writePage = (frame: HTMLElement, body: string) => {
  const doc = (frame as HTMLIFrameElement).contentDocument;
  if (!doc) throw new Error("iframe without a document");
  if (!doc.documentElement) doc.append(doc.createElement("html"));
  doc.documentElement.innerHTML = `<head></head><body>${body}</body>`;
};

const frameWindow = (frame: HTMLElement): Window => {
  if (!(frame instanceof HTMLIFrameElement) || !frame.contentWindow) {
    throw new Error("iframe without a window");
  }
  return frame.contentWindow;
};

const ping = (target: Window) =>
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

const posted = (spy: ReturnType<typeof vi.spyOn>) =>
  spy.mock.calls.map(([message]) => {
    if (typeof message !== "string") throw new Error("host must post strings");
    const envelope: { payload: { events: { event_name: string }[] } } = JSON.parse(message);
    return envelope.payload.events;
  });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DeviceFrame double buffering", () => {
  it("renders a single frame initially", () => {
    render(<Harness src="/preview/paywall/a" />);
    expect(frames()).toHaveLength(1);
  });

  it("keeps the old frame visible until the new one loads, then swaps", () => {
    const view = render(<Harness src="/preview/paywall/a" />);

    view.rerender(<Harness src="/preview/paywall/b" />);
    expect(frames()).toHaveLength(2);

    fireEvent.load(frames()[1]);
    act(() => {
      vi.runAllTimers();
    });

    const remaining = frames();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].getAttribute("src")).toBe("/preview/paywall/b");
  });

  it("abandons a stale pending frame when the src changes again", () => {
    const view = render(<Harness src="/preview/paywall/a" />);

    view.rerender(<Harness src="/preview/paywall/a?v=1" />);
    const stale = frames()[1];
    view.rerender(<Harness src="/preview/paywall/a?v=2" />);

    const mounted = frames();
    expect(mounted).toHaveLength(2);
    expect(mounted.map((frame) => frame.getAttribute("src"))).toEqual([
      "/preview/paywall/a",
      "/preview/paywall/a?v=2",
    ]);

    fireEvent.load(stale);
    act(() => {
      vi.runAllTimers();
    });
    expect(frames()).toHaveLength(2);

    fireEvent.load(frames()[1]);
    act(() => {
      vi.runAllTimers();
    });
    expect(frames()).toHaveLength(1);
    expect(frames()[0].getAttribute("src")).toBe("/preview/paywall/a?v=2");
  });

  it("reloadKey forces a fresh frame for the same src", () => {
    const view = render(<Harness src="/preview/paywall/a" />);
    view.rerender(<Harness src="/preview/paywall/a" reloadKey={1} />);
    expect(frames()).toHaveLength(2);
  });
});

describe("DeviceFrame as a host", () => {
  it("answers the frame's ping with the host burst, as a string envelope", () => {
    render(<Harness src="/preview/paywall/a" />);
    const target = frameWindow(frames()[0]);
    const post = vi.spyOn(target, "postMessage").mockImplementation(() => {});

    act(() => {
      ping(target);
    });

    const [burst] = posted(post);
    expect(burst?.map((event) => event.event_name)).toEqual([
      "template_variables",
      "experiment",
      "products",
      "template_substitutions_prefix",
      "paywall_open",
    ]);
    expect(burst?.[4]).toEqual({
      event_name: "paywall_open",
      paywall_id: "1",
      paywall_identifier: "plus",
    });
  });

  it("re-sends template_variables when the host state changes, not a reload", () => {
    const view = render(<Harness src="/preview/paywall/a" />);
    const target = frameWindow(frames()[0]);
    const post = vi.spyOn(target, "postMessage").mockImplementation(() => {});

    view.rerender(
      <Harness
        src="/preview/paywall/a"
        hostState={createHostState({
          paywallId: "1",
          paywallIdentifier: "plus",
          device: { platform: "iOS", interfaceStyle: "Dark" },
        })}
      />,
    );

    expect(frames()).toHaveLength(1);
    const [update] = posted(post);
    expect(update?.map((event) => event.event_name)).toEqual(["template_variables"]);
    expect(update?.[0]).toMatchObject({
      variables: { device: { platform: "iOS", interfaceStyle: "Dark" } },
    });
  });

  it("ignores pings from windows it does not host", () => {
    render(<Harness src="/preview/paywall/a" />);
    const target = frameWindow(frames()[0]);
    const post = vi.spyOn(target, "postMessage").mockImplementation(() => {});

    act(() => {
      ping(window);
    });

    expect(post).not.toHaveBeenCalled();
  });
});

const Stage = ({ width, height }: { width: number; height: number }) => (
  <div>
    <DeviceFrame
      width={width}
      height={height}
      title="preview"
      src="/preview/paywall/a"
      hostState={initialState}
      delegate={recordingDelegate()}
    />
    <DevicePlaceholder width={width} height={height}>
      Nothing here
    </DevicePlaceholder>
  </div>
);

describe("DeviceFrame presentation", () => {
  it("gives a drawer paywall only the drawer's own viewport, over a backdrop", () => {
    render(
      <DeviceFrame
        width={device.width}
        height={device.height}
        title="preview"
        src="/preview/paywall/a"
        hostState={initialState}
        delegate={recordingDelegate()}
        presentation={{ style: "drawer", height: 50, cornerRadius: 24 }}
      />,
    );
    const frame = frames()[0];
    expect(frame.getAttribute("width")).toBe(String(device.width));
    expect(frame.getAttribute("height")).toBe(String(Math.round(device.height * 0.5)));
    expect(screen.getByTestId("presentation-backdrop")).toBeDefined();
    const page = screen.getByTestId("presentation-page");
    expect(page.style.top).toBe(`${device.height - Math.round(device.height * 0.5)}px`);
    expect(page.style.borderRadius).toBe("24px 24px 0px 0px");
  });

  it("lays the frame out at its logical size, leaving zoom to the canvas", () => {
    render(<Harness src="/preview/paywall/a" />);
    const frame = screen.getByTestId("device-frame");
    expect(frame.style.width).toBe(`${device.width}px`);
    expect(frame.style.height).toBe(`${device.height}px`);
    expect(frames()[0].style.transform).toBe("");
  });

  it("gives a fullscreen paywall the whole device and no backdrop", () => {
    render(<Harness src="/preview/paywall/a" />);
    expect(frames()[0].getAttribute("height")).toBe(String(device.height));
    expect(screen.queryByTestId("presentation-backdrop")).toBeNull();
    expect(screen.queryByTestId("navigation-bar")).toBeNull();
  });

  it("keeps an Android paywall above the navigation bar, as the SDK does, except in landscape", () => {
    const pixel = deviceById("pixel-10");
    const props = {
      title: "preview",
      src: "/preview/paywall/a",
      hostState: initialState,
      delegate: recordingDelegate(),
      chrome: pixel.chrome,
    };
    const view = render(<DeviceFrame {...props} width={pixel.width} height={pixel.height} />);
    expect(frames()[0].getAttribute("height")).toBe(String(pixel.height - 24));
    expect(screen.getByTestId("navigation-bar").style.height).toBe("24px");
    view.unmount();

    render(<DeviceFrame {...props} width={pixel.height} height={pixel.width} landscape />);
    expect(frames()[0].getAttribute("height")).toBe(String(pixel.width));
    expect(screen.queryByTestId("navigation-bar")).toBeNull();
  });
});

describe("DevicePlaceholder beside a DeviceFrame", () => {
  it("is exactly the size of the frame, and follows it when the hardware changes", () => {
    const view = render(<Stage width={device.width} height={device.height} />);
    const frame = screen.getByTestId("device-frame");
    const placeholder = screen.getByTestId("device-placeholder");
    expect(placeholder.style.width).toBe(frame.style.width);
    expect(placeholder.style.height).toBe(frame.style.height);
    expect(placeholder.style.width).not.toBe("");

    const before = frame.style.width;
    const ipad = deviceById("ipad-pro-11");
    view.rerender(<Stage width={ipad.width} height={ipad.height} />);
    expect(screen.getByTestId("device-frame").style.width).not.toBe(before);
    expect(screen.getByTestId("device-placeholder").style.width).toBe(
      screen.getByTestId("device-frame").style.width,
    );
  });

  it("centers the placeholder copy on both axes", () => {
    render(<Stage width={device.width} height={device.height} />);
    const placeholder = screen.getByTestId("device-placeholder");
    for (const token of ["flex", "items-center", "justify-center", "text-center"]) {
      expect(placeholder.className).toContain(token);
    }
  });
});

describe("DeviceFrame in a browser", () => {
  const props = {
    title: "preview",
    src: "/preview/paywall/a",
    hostState: initialState,
    delegate: recordingDelegate(),
    width: device.width,
    height: device.height,
  };

  it("keeps the same iframe when it moves into Safari, dropping the sheet and the navigation bar", () => {
    vi.useFakeTimers();
    const pixel = deviceById("pixel-10");
    const drawer = { style: "drawer", height: 50, cornerRadius: 24 } as const;
    const view = render(<DeviceFrame {...props} chrome={pixel.chrome} presentation={drawer} />);
    const before = frames()[0];
    writePage(before, "<h1>Paywall</h1>");
    expect(screen.getByTestId("presentation-backdrop")).toBeDefined();

    view.rerender(
      <DeviceFrame
        {...props}
        chrome={pixel.chrome}
        presentation={drawer}
        browser={{ kind: "phone", top: 0, bottom: 0, statusBar: 64, right: 0 }}
      />,
    );
    expect(screen.getByTestId("device-screen").className).toContain("sw-switch-arrive");
    expect(screen.getByTestId("device-frame").getAttribute("data-browser")).toBe("phone");
    const leaving = screen.getByTestId("leaving-screen");
    expect(within(leaving).getByTestId("presentation-backdrop")).toBeDefined();
    expect(within(leaving).getByTestId("frozen-page")).toBeDefined();
    expect(screen.getAllByTestId("presentation-backdrop")).toHaveLength(1);
    expect(frames()).toEqual([before]);
    expect(screen.queryByTestId("navigation-bar")).toBeNull();
    expect(before.getAttribute("height")).toBe(String(device.height));
    expect(screen.getAllByTestId("browser-bottom-bar")).toHaveLength(1);
    act(() => vi.advanceTimersByTime(SWITCH_MS));
    expect(screen.getByTestId("device-screen").className).not.toContain("sw-switch");
    expect(screen.queryByTestId("leaving-screen")).toBeNull();
    expect(frames()).toEqual([before]);
    vi.useRealTimers();
  });

  it("paints the screen around a Safari page in the page's own background", () => {
    vi.useFakeTimers();
    render(
      <DeviceFrame
        {...props}
        browser={{ kind: "phone", top: 64, bottom: 98, statusBar: 64, right: 0 }}
      />,
    );
    const page = document.createElement("div");
    page.style.backgroundColor = "rgb(253, 253, 247)";
    Object.defineProperty(frames()[0], "contentDocument", {
      value: { body: page, documentElement: null, defaultView: window },
    });
    act(() => vi.advanceTimersByTime(400));
    expect(screen.getByTestId("device-screen").style.background).toBe("rgb(253, 253, 247)");
    vi.useRealTimers();
  });

  it("falls back to white around a Safari page it cannot read", () => {
    render(
      <DeviceFrame
        {...props}
        browser={{ kind: "phone", top: 64, bottom: 98, statusBar: 64, right: 0 }}
      />,
    );
    expect(screen.getByTestId("device-screen").style.background).toBe("rgb(255, 255, 255)");
  });

  it("fits the page between the bars the browser reserves", () => {
    render(
      <DeviceFrame
        {...props}
        browser={{ kind: "phone", top: 64, bottom: 98, statusBar: 64, right: 0 }}
      />,
    );
    expect(screen.getByTestId("presentation-page").style.top).toBe("64px");
    expect(frames()[0].getAttribute("height")).toBe(String(device.height - 64 - 98));
  });

  it("draws the tablet bar under the status bar, and the desktop bar with traffic lights", () => {
    const view = render(
      <DeviceFrame
        {...props}
        browser={{ kind: "tablet", top: 90, bottom: 0, statusBar: 24, right: 12 }}
        theme="dark"
      />,
    );
    expect(screen.getByTestId("browser-top-bar").style.top).toBe("24px");
    expect(screen.getByTestId("browser-top-bar").style.height).toBe("66px");
    expect(screen.getByTestId("browser-top-bar").style.right).toBe("12px");
    expect(screen.getByText("superwall.com")).toBeDefined();
    view.unmount();

    render(
      <DeviceFrame
        {...props}
        browser={{ kind: "desktop", top: 52, bottom: 0, statusBar: 0, right: 0 }}
      />,
    );
    expect(screen.getByTestId("browser-chrome-desktop")).toBeDefined();
    expect(screen.getByTestId("browser-top-bar").style.height).toBe("52px");
  });

  it("shades the phone bar for a dark preview", () => {
    render(
      <DeviceFrame
        {...props}
        browser={{ kind: "phone", top: 0, bottom: 0, statusBar: 64, right: 0 }}
        theme="dark"
      />,
    );
    expect(screen.getByTestId("browser-bottom-bar").style.color).toBe("rgb(255, 255, 255)");
    expect(screen.getByTestId("device-screen").style.background).toBe("rgb(0, 0, 0)");
  });
});

const onTheWeb = () =>
  ({ platform: "iOS", web: true, place: { where: "app", teleported: false } }) as const;
const inAndroidApp = () =>
  ({ platform: "Android", web: false, place: { where: "app", teleported: false } }) as const;

describe("DeviceFrame purchase sheets", () => {
  const props = {
    title: "preview",
    src: "/preview/paywall/a",
    hostState: initialState,
    delegate: recordingDelegate(),
    width: device.width,
    height: device.height,
  };
  const annual = {
    reference: "annual",
    productId: "pro_5999_year",
    variables: { price: "$59.99", period: "year" },
  };
  const monthly = {
    reference: "monthly",
    productId: "test:price_1:no-trial",
    variables: { price: "$9.99", period: "month" },
  };
  const custom = {
    reference: "lifetime",
    productId: "custom|lifetime",
    variables: { price: "$99.99" },
  };

  it("draws the pane's open sheet above the page and browser bars, under the device chrome", () => {
    const sheets = createPurchaseSheetStore(onTheWeb);
    render(
      <DeviceFrame
        {...props}
        chrome={device.chrome}
        browser={{ kind: "phone", top: 0, bottom: 0, statusBar: 64, right: 0 }}
        sheets={sheets}
      />,
    );
    expect(screen.queryByTestId("purchase-sheet")).toBeNull();

    act(() => {
      void sheets.open(annual);
    });
    const sheet = screen.getByTestId("purchase-sheet");
    expect(sheet.dataset.sheet).toBe("appStore");
    expect(screen.getByRole("dialog", { name: "App Store" })).toBeDefined();
    expect(screen.getByText("$59.99 per year")).toBeDefined();

    const layers = [...screen.getByTestId("device-frame").children];
    const at = (element: Element) =>
      layers.findIndex((layer) => layer === element || layer.contains(element));
    expect(at(sheet)).toBeGreaterThan(at(screen.getByTestId("browser-bottom-bar")));
    expect(at(sheet)).toBeLessThan(at(screen.getByTestId("device-chrome")));
  });

  it("sits the Stripe sheet over the home indicator, and above an Android navigation bar", () => {
    const sheets = createPurchaseSheetStore(onTheWeb);
    const view = render(<DeviceFrame {...props} chrome={device.chrome} sheets={sheets} />);
    act(() => {
      void sheets.open(monthly);
    });
    const embedded = () => screen.getByRole("dialog", { name: "Checkout" });
    expect(embedded().parentElement?.style.paddingBottom).toBe("6px");
    expect(embedded().style.borderRadius).toBe(`${(device.chrome?.radius ?? 0) - 6}px`);
    view.unmount();
    act(() => sheets.reset());

    const pixel = deviceById("pixel-10");
    const navigationBar = pixel.chrome?.navigationBarHeight ?? 0;
    const android = createPurchaseSheetStore(() => ({
      platform: "Android",
      web: false,
      place: { where: "app", teleported: false },
    }));
    render(
      <DeviceFrame
        {...props}
        width={pixel.width}
        height={pixel.height}
        chrome={pixel.chrome}
        sheets={android}
      />,
    );
    act(() => {
      void android.open(monthly);
    });
    expect(embedded().parentElement?.style.paddingBottom).toBe(`${navigationBar + 6}px`);

    act(() => {
      void android.open(annual);
    });
    expect(screen.getByRole("dialog", { name: "Google Play" }).style.paddingBottom).toBe(
      `${navigationBar + 16}px`,
    );
  });

  it("answers the purchase from the sheet's confirm, cancel or backdrop", async () => {
    vi.useFakeTimers();
    const sheets = createPurchaseSheetStore(onTheWeb);
    render(<DeviceFrame {...props} theme="dark" sheets={sheets} />);
    const outcomes: string[] = [];
    const buy = () =>
      act(async () => {
        void sheets.open(custom).then((outcome) => outcomes.push(outcome));
      });

    await buy();
    expect(screen.getByRole("dialog", { name: "Custom store checkout" })).toBeDefined();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Complete purchase" })),
    );
    await act(async () => vi.runAllTimers());
    expect(screen.getByTestId("purchase-sheet").dataset.state).toBe("closed");
    await act(async () => vi.runAllTimers());
    expect(screen.queryByTestId("purchase-sheet")).toBeNull();

    await buy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));

    await buy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel purchase" })));

    expect(outcomes).toEqual(["completed", "abandoned", "abandoned"]);
    vi.useRealTimers();
  });

  it("slides a settled sheet away before removing it, and opens the next one at once", async () => {
    vi.useFakeTimers();
    const sheets = createPurchaseSheetStore(onTheWeb);
    render(<DeviceFrame {...props} sheets={sheets} />);
    const outcomes: string[] = [];
    const buy = () =>
      act(async () => {
        void sheets.open(custom).then((outcome) => outcomes.push(outcome));
      });

    await buy();
    expect(screen.getByTestId("purchase-sheet").dataset.state).toBe("open");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    const leaving = screen.getByTestId("purchase-sheet");
    expect(leaving.dataset.state).toBe("closed");
    expect(leaving.getAttribute("aria-hidden")).toBe("true");
    expect(
      (screen.getByRole("button", { name: "Cancel purchase", hidden: true }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Cancel", hidden: true })),
    );
    expect(outcomes).toEqual(["abandoned"]);

    await act(async () => vi.advanceTimersByTime(SHEET_CLOSE_MS - 10));
    expect(screen.getByTestId("purchase-sheet").dataset.state).toBe("closed");
    await buy();
    expect(screen.getByTestId("purchase-sheet").dataset.state).toBe("open");
    await act(async () => vi.advanceTimersByTime(SHEET_CLOSE_MS));
    expect(screen.getByTestId("purchase-sheet").dataset.state).toBe("open");

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    await act(async () => vi.advanceTimersByTime(SHEET_CLOSE_MS));
    expect(screen.queryByTestId("purchase-sheet")).toBeNull();
    expect(outcomes).toEqual(["abandoned", "abandoned"]);
    vi.useRealTimers();
  });

  it("removes a settled sheet at once when motion is reduced", async () => {
    const original = window.matchMedia;
    window.matchMedia = (query: string) => ({ matches: true, media: query }) as MediaQueryList;
    vi.useFakeTimers();
    const sheets = createPurchaseSheetStore(onTheWeb);
    render(<DeviceFrame {...props} sheets={sheets} />);
    await act(async () => {
      void sheets.open(custom);
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    await act(async () => vi.advanceTimersByTime(0));
    expect(screen.queryByTestId("purchase-sheet")).toBeNull();
    vi.useRealTimers();
    window.matchMedia = original;
  });

  it("shows no app alert after a purchase on a web surface", async () => {
    const sheets = createPurchaseSheetStore(onTheWeb);
    render(<DeviceFrame {...props} chrome={device.chrome} sheets={sheets} />);
    await act(async () => {
      void sheets.open(monthly);
    });
    await act(async () => sheets.settle("completed"));
    expect(screen.queryByTestId("purchased-alert")).toBeNull();
  });

  it("ends a purchase in the You're all set alert and keeps the paywall where it is", async () => {
    vi.useFakeTimers();
    const sheets = createPurchaseSheetStore(inAndroidApp);
    render(<DeviceFrame {...props} chrome={device.chrome} sheets={sheets} />);
    const page = screen.getByTestId("presentation-page");
    expect(screen.queryByTestId("purchased-alert")).toBeNull();

    await act(async () => {
      void sheets.open(monthly);
    });
    await act(async () => sheets.settle("completed"));
    expect(screen.getByTestId("presentation-page")).toBe(page);
    expect(page.style.transform).toBe("");
    const alert = screen.getByTestId("purchased-alert");
    expect(alert.dataset.sheet).toBe("embedded");
    expect(screen.getByRole("alertdialog", { name: "You’re all set." })).toBeDefined();
    expect(screen.getByText("Your purchase was successful.")).toBeDefined();
    expect(screen.queryByText("[Environment: Sandbox]")).toBeNull();
    const layers = [...screen.getByTestId("device-frame").children];
    const at = (element: Element) =>
      layers.findIndex((layer) => layer === element || layer.contains(element));
    expect(at(alert)).toBeGreaterThan(at(page));
    expect(at(alert)).toBeLessThan(at(screen.getByTestId("device-chrome")));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "OK" })));
    expect(screen.getByTestId("purchased-alert").dataset.state).toBe("closed");
    await act(async () => vi.advanceTimersByTime(SHEET_CLOSE_MS));
    expect(screen.queryByTestId("purchased-alert")).toBeNull();
    vi.useRealTimers();
  });

  it("leaves an App Store purchase to its sheet, which already ends in the alert", async () => {
    const sheets = createPurchaseSheetStore(onTheWeb);
    render(<DeviceFrame {...props} chrome={device.chrome} sheets={sheets} />);
    await act(async () => {
      void sheets.open(annual);
    });
    await act(async () => sheets.settle("completed"));
    expect(screen.queryByTestId("purchased-alert")).toBeNull();
  });

  it("draws Android's dialog on an Android device", async () => {
    const sheets = createPurchaseSheetStore(() => ({
      platform: "Android",
      web: false,
      place: { where: "app", teleported: false },
    }));
    render(<DeviceFrame {...props} sheets={sheets} theme="dark" />);
    await act(async () => {
      void sheets.open(monthly);
    });
    await act(async () => sheets.settle("completed"));
    expect(screen.getByRole("alertdialog", { name: "You’re all set." })).toBeDefined();
    expect(
      (screen.getByTestId("purchased-alert").firstElementChild as HTMLElement).style.background,
    ).toBe("rgba(0, 0, 0, 0.32)");
  });

  it("draws no sheet without a store", () => {
    render(<DeviceFrame {...props} />);
    expect(screen.queryByTestId("purchase-sheet")).toBeNull();
  });
});

const screenClass = () => screen.getByTestId("device-screen").className;
const browserOf = () => screen.getByTestId("device-frame").getAttribute("data-browser");

describe("DeviceFrame switching to Safari", () => {
  const props = {
    title: "preview",
    src: "/preview/paywall/a",
    hostState: initialState,
    delegate: recordingDelegate(),
    width: device.width,
    height: device.height,
    chrome: device.chrome,
  };
  const phone = { kind: "phone", top: 62, bottom: 84, statusBar: 62, right: 0 } as const;
  const stripe = {
    reference: "annual",
    productId: "test:price_1:no-trial",
    variables: { price: "$59.99", period: "year" },
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("slides a frozen copy of the app away while the live page arrives in Safari, already loaded", () => {
    const view = render(<DeviceFrame {...props} />);
    writePage(frames()[0], "<h1>What are you after?</h1>");
    view.rerender(<DeviceFrame {...props} browser={phone} backTo="Headless SW" />);
    expect(browserOf()).toBe("phone");
    expect(screenClass()).toContain("sw-switch-arrive");
    expect(screenClass()).not.toContain("sw-switch-back");
    const leaving = screen.getByTestId("leaving-screen");
    expect(leaving.className).toContain("sw-switch-away");
    expect(leaving.className).not.toContain("sw-switch-back");
    const still = within(leaving).getByTestId("frozen-page") as HTMLIFrameElement;
    expect(still.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(still.getAttribute("src")).toBeNull();
    expect(still.srcdoc).toContain("What are you after?");
    expect(within(leaving).queryByTestId("browser-bottom-bar")).toBeNull();
    expect(screen.queryByTestId("status-breadcrumb")).toBeNull();
    act(() => vi.advanceTimersByTime(SWITCH_MS));
    expect(screen.getByTestId("status-breadcrumb").textContent).toBe("Headless SW");
    expect(screenClass()).not.toContain("sw-switch");
    expect(screen.queryByTestId("leaving-screen")).toBeNull();
  });

  it("slides Safari's last page away and brings the app back as it was left", () => {
    const view = render(<DeviceFrame {...props} />);
    writePage(frames()[0], "<h1>What are you after?</h1>");
    view.rerender(<DeviceFrame {...props} browser={phone} backTo="Headless SW" />);
    act(() => vi.advanceTimersByTime(SWITCH_MS));
    writePage(frames()[0], "<h1>Go Pro</h1>");
    act(() => vi.advanceTimersByTime(400));
    writePage(frames()[0], "<h1>Read more, faster</h1>");
    view.rerender(<DeviceFrame {...props} />);
    expect(browserOf()).toBeNull();
    expect(screenClass()).toContain("sw-switch-arrive");
    expect(screenClass()).toContain("sw-switch-back");
    const leaving = screen.getByTestId("leaving-screen");
    expect(leaving.className).toContain("sw-switch-back");
    expect(within(leaving).getByTestId("browser-bottom-bar")).toBeDefined();
    expect((within(leaving).getByTestId("frozen-page") as HTMLIFrameElement).srcdoc).toContain(
      "Go Pro",
    );
    const returning = screen.getByTestId("returning-app");
    expect(returning.className).toContain("sw-switch-arrive");
    expect((within(returning).getByTestId("frozen-page") as HTMLIFrameElement).srcdoc).toContain(
      "What are you after?",
    );
    expect(screen.queryByTestId("status-breadcrumb")).toBeNull();
    act(() => vi.advanceTimersByTime(SWITCH_MS));
    expect(screenClass()).not.toContain("sw-switch");
    expect(screen.queryByTestId("leaving-screen")).toBeNull();
    expect(screen.queryByTestId("returning-app")).toBeNull();
  });

  it("keeps the page as it was when the shopper tapped, not as it navigates away", () => {
    const view = render(<DeviceFrame {...props} browser={phone} backTo="Headless SW" />);
    writePage(frames()[0], "<h1>Go Pro</h1>");
    frameWindow(frames()[0]).dispatchEvent(new Event("pointerdown"));
    act(() => vi.advanceTimersByTime(400));
    writePage(frames()[0], "<h1>Read more, faster</h1>");
    act(() => vi.advanceTimersByTime(800));
    view.rerender(<DeviceFrame {...props} />);
    expect(
      (within(screen.getByTestId("leaving-screen")).getByTestId("frozen-page") as HTMLIFrameElement)
        .srcdoc,
    ).toContain("Go Pro");
  });

  it("freezes the app as it was at the tap, before its own page starts to leave", () => {
    const view = render(<DeviceFrame {...props} />);
    writePage(frames()[0], "<h1>What are you after?</h1>");
    frameWindow(frames()[0]).dispatchEvent(new Event("pointerdown"));
    writePage(frames()[0], "<h1>Leaving</h1>");
    view.rerender(<DeviceFrame {...props} browser={phone} />);
    expect(
      (within(screen.getByTestId("leaving-screen")).getByTestId("frozen-page") as HTMLIFrameElement)
        .srcdoc,
    ).toContain("What are you after?");
  });

  it("watches every page that loads for the shopper's taps", () => {
    const view = render(<DeviceFrame {...props} />);
    view.rerender(<DeviceFrame {...props} src="/preview/paywall/b" />);
    const next = frames()[1];
    fireEvent.load(next);
    writePage(next, "<h1>Next</h1>");
    frameWindow(next).dispatchEvent(new Event("pointerdown"));
    act(() => vi.advanceTimersByTime(400));
    writePage(next, "<h1>Leaving</h1>");
    view.rerender(<DeviceFrame {...props} src="/preview/paywall/b" browser={phone} />);
    expect(screen.getByTestId("leaving-screen")).toBeDefined();
  });

  it("keeps Safari's page as it was when the breadcrumb was tapped", () => {
    const view = render(<DeviceFrame {...props} browser={phone} backTo="Headless SW" />);
    writePage(frames()[0], "<h1>Go Pro</h1>");
    vi.spyOn(frameWindow(frames()[0]), "postMessage").mockImplementation(() => {});
    fireEvent.click(screen.getByTestId("status-breadcrumb"));
    writePage(frames()[0], "<h1>Read more, faster</h1>");
    act(() => vi.advanceTimersByTime(400));
    view.rerender(<DeviceFrame {...props} />);
    expect(
      (within(screen.getByTestId("leaving-screen")).getByTestId("frozen-page") as HTMLIFrameElement)
        .srcdoc,
    ).toContain("Go Pro");
  });

  it("takes the page again at every tap, so a quick second tap is what slides away", () => {
    const view = render(<DeviceFrame {...props} />);
    writePage(frames()[0], "<h1>What are you after?</h1>");
    frameWindow(frames()[0]).dispatchEvent(new Event("pointerdown"));
    view.rerender(<DeviceFrame {...props} browser={phone} backTo="Headless SW" />);
    act(() => vi.advanceTimersByTime(SWITCH_MS));
    writePage(frames()[0], "<h1>Go Pro</h1>");
    frameWindow(frames()[0]).dispatchEvent(new Event("pointerdown"));
    writePage(frames()[0], "<h1>What are you after?</h1>");
    view.rerender(<DeviceFrame {...props} />);
    expect(
      (within(screen.getByTestId("leaving-screen")).getByTestId("frozen-page") as HTMLIFrameElement)
        .srcdoc,
    ).toContain("Go Pro");
  });

  it("stages the frozen screen at the tap and moves it in without a reload where the browser can", () => {
    const moved: Node[] = [];
    const moveBefore = vi.fn(function (this: Element, node: Node, child: Node | null) {
      moved.push(node);
      this.insertBefore(node, child);
    });
    Object.defineProperty(Element.prototype, "moveBefore", {
      value: moveBefore,
      configurable: true,
    });
    try {
      const view = render(<DeviceFrame {...props} />);
      writePage(frames()[0], "<h1>What are you after?</h1>");
      frameWindow(frames()[0]).dispatchEvent(new Event("pointerdown"));
      const staged = screen.getByTestId("staged-screen").firstElementChild;
      expect(staged).not.toBeNull();
      expect(within(staged as HTMLElement).getByTestId("frozen-page")).toBeDefined();
      view.rerender(<DeviceFrame {...props} browser={phone} backTo="Headless SW" />);
      const leaving = screen.getByTestId("leaving-screen");
      expect(leaving.firstElementChild).toBe(staged);
      expect(moved).toContain(staged);
      expect(screen.getByTestId("staged-screen").childElementCount).toBe(0);

      act(() => vi.advanceTimersByTime(SWITCH_MS));
      view.rerender(<DeviceFrame {...props} />);
      expect(screen.getByTestId("returning-app").firstElementChild).toBe(staged);
    } finally {
      delete (Element.prototype as { moveBefore?: unknown }).moveBefore;
    }
  });

  it("freezes the screen anew when the staged copy is stale or from the other side", () => {
    const view = render(<DeviceFrame {...props} />);
    writePage(frames()[0], "<h1>Old tap</h1>");
    frameWindow(frames()[0]).dispatchEvent(new Event("pointerdown"));
    act(() => vi.advanceTimersByTime(2000));
    writePage(frames()[0], "<h1>Now</h1>");
    view.rerender(<DeviceFrame {...props} browser={phone} />);
    expect(
      (within(screen.getByTestId("leaving-screen")).getByTestId("frozen-page") as HTMLIFrameElement)
        .srcdoc,
    ).toContain("Now");
  });

  it("shows Safari's Open prompt over the page; Open goes back to the app and Cancel hands focus back", () => {
    const sheets = createPurchaseSheetStore();
    render(<DeviceFrame {...props} browser={phone} sheets={sheets} backTo="Headless SW" />);
    const target = frameWindow(frames()[0]);
    const send = vi.spyOn(target, "postMessage").mockImplementation(() => {});
    const focus = vi.spyOn(target, "focus").mockImplementation(() => {});
    act(() => sheets.askToOpenApp());
    expect(
      screen.getByRole("alertdialog", { name: "Open this page in “Your App”?" }),
    ).toBeDefined();

    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("open-app-prompt")).toBeNull();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(button);
    button.remove();

    act(() => sheets.askToOpenApp());
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.queryByTestId("open-app-prompt")).toBeNull();
    expect(posted(send).flat()).toContainEqual({ event_name: "back_button_input" });
  });

  it("shows the staged screen the moment the shopper leaves, before the switch catches up", () => {
    const sheets = createPurchaseSheetStore();
    render(<DeviceFrame {...props} browser={phone} sheets={sheets} backTo="Headless SW" />);
    act(() => vi.advanceTimersByTime(SWITCH_MS));
    writePage(frames()[0], "<h1>Go Pro</h1>");
    const staging = screen.getByTestId("staged-screen");
    sheets.placeChanged({ where: "app", teleported: true });
    expect(staging.style.visibility).toBe("");

    frameWindow(frames()[0]).dispatchEvent(new Event("pointerdown"));
    sheets.placeChanged({ where: "browser", teleported: true, route: "plan" });
    expect(staging.style.visibility).toBe("");
    sheets.placeChanged({ where: "app", teleported: true });
    expect(staging.style.visibility).toBe("visible");
    act(() => vi.advanceTimersByTime(SWITCH_MS));
    expect(staging.style.visibility).toBe("");
  });

  it("leaves the staged screen hidden for reduced motion", () => {
    const sheets = createPurchaseSheetStore();
    render(<DeviceFrame {...props} browser={phone} sheets={sheets} />);
    frameWindow(frames()[0]).dispatchEvent(new Event("pointerdown"));
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );
    sheets.placeChanged({ where: "app", teleported: true });
    expect(screen.getByTestId("staged-screen").style.visibility).toBe("");
    vi.unstubAllGlobals();
  });

  it("never shows the Open prompt in the app", () => {
    const sheets = createPurchaseSheetStore();
    render(<DeviceFrame {...props} sheets={sheets} />);
    act(() => sheets.askToOpenApp());
    expect(screen.queryByTestId("open-app-prompt")).toBeNull();
  });

  it("swaps at once when the layout changes without leaving the app, or the device changes", () => {
    const view = render(<DeviceFrame {...props} browser={phone} />);
    view.rerender(<DeviceFrame {...props} browser={{ ...phone, kind: "tablet", top: 90 }} />);
    expect(browserOf()).toBe("tablet");
    expect(screenClass()).not.toContain("sw-switch");

    view.rerender(<DeviceFrame {...props} width={820} height={1180} />);
    expect(browserOf()).toBeNull();
    expect(screenClass()).not.toContain("sw-switch");
    expect(screen.queryByTestId("leaving-screen")).toBeNull();
  });

  it("swaps at once for reduced motion", () => {
    const matchMedia = vi.fn(() => ({ matches: true }));
    vi.stubGlobal("matchMedia", matchMedia);
    const view = render(<DeviceFrame {...props} />);
    view.rerender(<DeviceFrame {...props} browser={phone} />);
    expect(browserOf()).toBe("phone");
    expect(screen.queryByTestId("leaving-screen")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("settles on where the preview ended up when a switch is cut short", () => {
    const view = render(<DeviceFrame {...props} />);
    view.rerender(<DeviceFrame {...props} browser={phone} />);
    expect(screen.getByTestId("leaving-screen")).toBeDefined();
    view.rerender(<DeviceFrame {...props} />);
    expect(screen.getAllByTestId("leaving-screen")).toHaveLength(1);
    expect(screen.getByTestId("leaving-screen").className).toContain("sw-switch-back");
    expect(screenClass()).toContain("sw-switch-arrive");
    act(() => vi.advanceTimersByTime(SWITCH_MS));
    expect(browserOf()).toBeNull();
    expect(screenClass()).not.toContain("sw-switch");
  });

  it("opens Stripe's hosted checkout over the app, and alerts once the app is back", async () => {
    const sheets = createPurchaseSheetStore(() => ({
      platform: "iOS",
      web: false,
      place: { where: "app", teleported: false },
      appName: "Headless SW",
    }));
    render(<DeviceFrame {...props} sheets={sheets} theme="dark" />);
    await act(async () => {
      void sheets.open(stripe);
    });
    expect(screen.getByTestId("hosted-checkout")).toBeDefined();
    expect(screen.queryByTestId("purchase-sheet")).toBeNull();
    expect(screenClass()).toContain("sw-switch-away");
    expect(screen.getByTestId("status-breadcrumb").textContent).toBe("Headless SW");
    expect(screen.getByTestId("device-chrome").style.color).toBe("rgba(0, 0, 0, 0.95)");

    await act(async () => sheets.settle("completed"));
    expect(screenClass()).toContain("sw-switch-arrive");
    expect(screen.getByTestId("hosted-checkout").dataset.state).toBe("closed");
    expect(screen.queryByTestId("purchased-alert")).toBeNull();
    await act(async () => vi.advanceTimersByTime(SWITCH_MS));
    expect(screenClass()).not.toContain("sw-switch");
    expect(screen.getByTestId("purchased-alert").dataset.sheet).toBe("hosted");
    await act(async () => vi.advanceTimersByTime(SHEET_CLOSE_MS));
    expect(screen.queryByTestId("hosted-checkout")).toBeNull();
  });

  it("sends the paywall back when the app breadcrumb is tapped, and only in Safari", () => {
    const view = render(<DeviceFrame {...props} browser={phone} backTo="Headless SW" />);
    const target = frameWindow(frames()[0]);
    const post = vi.spyOn(target, "postMessage").mockImplementation(() => {});
    const crumb = screen.getByTestId("status-breadcrumb");
    expect(crumb.className).toContain("pointer-events-auto");
    fireEvent.click(crumb);
    expect(
      posted(post)
        .flat()
        .map((event) => event.event_name),
    ).toEqual(["back_button_input"]);
    fireEvent.click(crumb);
    expect(posted(post)).toHaveLength(2);

    view.rerender(<DeviceFrame {...props} />);
    act(() => vi.advanceTimersByTime(SWITCH_MS));
    expect(screen.queryByTestId("status-breadcrumb")).toBeNull();
  });

  it("shows a teleported purchase's alert only once the app has switched back", async () => {
    let place: PreviewPlace = { where: "browser", teleported: true };
    const sheets = createPurchaseSheetStore(() => ({ platform: "iOS", web: false, place }));
    const view = render(
      <DeviceFrame {...props} browser={phone} backTo="Headless SW" sheets={sheets} />,
    );
    await act(async () => {
      void sheets.open(stripe);
    });
    await act(async () => sheets.settle("completed"));
    expect(screen.queryByTestId("purchased-alert")).toBeNull();

    place = { where: "app", teleported: true };
    view.rerender(<DeviceFrame {...props} sheets={sheets} />);
    await act(async () => sheets.placeChanged(place));
    expect(screen.queryByTestId("purchased-alert")).toBeNull();
    await act(async () => vi.advanceTimersByTime(SWITCH_MS));
    expect(screen.getByTestId("purchased-alert").dataset.state).toBe("open");
  });
});

const frameWith = (body: string, html: string): HTMLIFrameElement => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const doc = frame.contentDocument;
  if (!doc) throw new Error("iframe without a document");
  doc.body.style.backgroundColor = body;
  doc.documentElement.style.backgroundColor = html;
  return frame;
};

describe("pageColorOf", () => {
  afterEach(() => {
    for (const frame of document.querySelectorAll("iframe")) frame.remove();
  });

  it("reads the body's background, then the document's", () => {
    expect(pageColorOf(frameWith("rgb(1, 2, 3)", "rgb(4, 5, 6)"))).toBe("rgb(1, 2, 3)");
    expect(pageColorOf(frameWith("transparent", "rgb(4, 5, 6)"))).toBe("rgb(4, 5, 6)");
    expect(pageColorOf(frameWith("transparent", "transparent"))).toBeUndefined();
  });

  it("reads nothing from a missing or cross-origin page", () => {
    expect(pageColorOf(undefined)).toBeUndefined();
    expect(pageColorOf(null)).toBeUndefined();
    const sealed = document.createElement("iframe");
    Object.defineProperty(sealed, "contentDocument", {
      get: () => {
        throw new Error("cross-origin");
      },
    });
    expect(pageColorOf(sealed)).toBeUndefined();
    const detached = document.createElement("iframe");
    expect(pageColorOf(detached)).toBeUndefined();
  });
});
