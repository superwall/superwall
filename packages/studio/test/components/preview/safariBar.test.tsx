import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SAFARI_HOST,
  SafariBottomBar,
  SafariScreen,
  useLoaded,
} from "../../../src/components/preview/SafariBar";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SafariBottomBar", () => {
  it("lays out back, the address and tabs as Safari does on an iPhone", () => {
    render(<SafariBottomBar />);
    const bar = screen.getByTestId("browser-bottom-bar");
    expect(bar.style.bottom).toBe("34px");
    expect(bar.style.height).toBe("48px");
    expect(bar.style.paddingLeft).toBe("34px");
    expect(bar.style.gap).toBe("8px");
    expect(bar.style.color).toBe("rgb(0, 0, 0)");
    expect(screen.getByText(SAFARI_HOST)).toBeTruthy();
    expect(screen.queryByTestId("safari-progress")).toBeNull();
    expect(bar.dataset.loading).toBeUndefined();
  });

  it("shows a stop button and the progress line while the page loads, in either theme", () => {
    render(<SafariBottomBar host="stripe.com" loading theme="dark" />);
    const bar = screen.getByTestId("browser-bottom-bar");
    expect(bar.dataset.loading).toBe("true");
    expect(bar.style.color).toBe("rgb(255, 255, 255)");
    expect(screen.getByText("stripe.com")).toBeTruthy();
    expect(screen.getByTestId("safari-progress").className).toContain("sw-safari-progress");
  });
});

describe("SafariScreen", () => {
  it("keeps the page blank until it has loaded", () => {
    const view = render(
      <SafariScreen loaded={false} page="#000000">
        <p>Page</p>
      </SafariScreen>,
    );
    expect(screen.getByTestId("safari-blank").style.opacity).toBe("1");
    expect(screen.getByTestId("safari-blank").style.background).toBe("rgb(0, 0, 0)");
    view.rerender(
      <SafariScreen loaded>
        <p>Page</p>
      </SafariScreen>,
    );
    expect(screen.getByTestId("safari-blank").style.opacity).toBe("0");
    expect(screen.getByText("Page")).toBeTruthy();
  });
});

describe("useLoaded", () => {
  it("turns true once the delay has passed, and not before", () => {
    const { result, unmount } = renderHook(() => useLoaded(300));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(299));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
    unmount();
  });
});
