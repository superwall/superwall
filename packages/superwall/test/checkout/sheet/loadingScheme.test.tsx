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
