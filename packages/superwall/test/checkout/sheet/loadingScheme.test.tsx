import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SuperwallProvider } from "../../../src";
import { startLoading, stopLoading } from "../../../src/checkout/loading";
import { LoadingOverlay } from "../../../src/checkout/sheet/LoadingOverlay";
import { createHost, flush, testConfig } from "../../helpers";

const html = document.documentElement;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  stopLoading();
  vi.useRealTimers();
  html.removeAttribute("style");
  document.body.removeAttribute("style");
});

it("keeps the dark background when the scheme turns dark while the loader is up", async () => {
  const { transport, host } = createHost({ device: { interfaceStyle: "Light" } });
  render(
    <SuperwallProvider
      config={{ ...testConfig, background: { light: "#ffffff", dark: "#141414" } }}
      transport={transport}
    >
      <LoadingOverlay />
    </SuperwallProvider>,
  );
  await flush();
  expect(html.style.backgroundColor).toBe("rgb(255, 255, 255)");

  act(() => startLoading());
  act(() => {
    vi.advanceTimersByTime(400);
  });
  expect(html.style.backgroundColor).toBe("rgb(189, 189, 189)");

  await act(async () => {
    host.update({ device: { interfaceStyle: "Dark" } });
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(html.style.backgroundColor).toBe("rgb(15, 15, 15)");
  expect(document.body.style.backgroundColor).toBe("rgb(15, 15, 15)");

  act(() => stopLoading());
  act(() => {
    vi.advanceTimersByTime(400);
  });
  expect(html.style.backgroundColor).toBe("rgb(20, 20, 20)");
  expect(html.style.getPropertyPriority("background-color")).toBe("");
  expect(document.body.style.backgroundColor).toBe("");
});

it("pins the loader to the scrolled viewport while active and releases after fade-out or unmount", async () => {
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(2400);
  vi.spyOn(document.documentElement, "scrollWidth", "get").mockReturnValue(400);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 400 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(window, "scrollY", { configurable: true, value: 650 });

  const { container, unmount } = render(<LoadingOverlay />);
  const loader = container.querySelector(".sw-loader") as HTMLElement;
  expect(loader.style.top).toBe("");

  act(() => startLoading());
  expect(loader.style.top).toBe("490px");
  expect(loader.style.height).toBe("1120px");
  expect(loader.style.getPropertyValue("--sw-pin-top")).toBe("160px");
  expect(loader.style.getPropertyValue("--sw-pin-bottom")).toBe("160px");

  act(() => stopLoading());
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(loader.style.top).toBe("490px");

  act(() => startLoading());
  act(() => {
    vi.advanceTimersByTime(300);
  });
  expect(loader.style.top).toBe("490px");

  act(() => stopLoading());
  act(() => {
    vi.advanceTimersByTime(300);
  });
  expect(loader.style.top).toBe("");
  expect(loader.style.getPropertyValue("--sw-pin-top")).toBe("");

  act(() => startLoading());
  act(() => stopLoading());
  unmount();
  vi.restoreAllMocks();
});
