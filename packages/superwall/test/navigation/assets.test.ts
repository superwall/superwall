import { afterEach, describe, expect, it, vi } from "vitest";
import { assetsForLocale, readRouteAsset, whenIdle } from "../../src/navigation/assets";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("whenIdle", () => {
  it("uses the idle callback where the browser has one, and cancels it", () => {
    const cancel = vi.fn();
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn(() => 7),
    );
    vi.stubGlobal("cancelIdleCallback", cancel);

    const run = vi.fn();
    whenIdle(run)();

    expect(window.requestIdleCallback).toHaveBeenCalledWith(run);
    expect(cancel).toHaveBeenCalledWith(7);
  });

  it("falls back to a timer where it does not", () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestIdleCallback", undefined);

    const run = vi.fn();
    const stop = whenIdle(run);
    vi.advanceTimersByTime(200);
    expect(run).toHaveBeenCalledOnce();

    const stopSecond = whenIdle(run);
    stopSecond();
    vi.advanceTimersByTime(200);
    expect(run).toHaveBeenCalledOnce();
    stop();
  });
});

describe("readRouteAsset", () => {
  it("keeps a string locale and drops any other", () => {
    expect(readRouteAsset({ url: "https://cdn/a.jpg", as: "image", locale: "de" })).toEqual({
      url: "https://cdn/a.jpg",
      as: "image",
      locale: "de",
    });
    expect(readRouteAsset({ url: "https://cdn/a.jpg", as: "image", locale: 7 })).toEqual({
      url: "https://cdn/a.jpg",
      as: "image",
    });
  });
});

describe("assetsForLocale", () => {
  const untagged = { url: "https://cdn/a.jpg", as: "image" } as const;
  const german = { url: "https://cdn/de.jpg", as: "image", locale: "de" } as const;
  const brazilian = { url: "https://cdn/pt.jpg", as: "image", locale: "pt-BR" } as const;

  it("keeps untagged assets and the ones for the locale, matching case-insensitively", () => {
    expect(assetsForLocale([untagged, german, brazilian], "pt-br")).toEqual([untagged, brazilian]);
  });

  it("keeps only untagged assets while no locale is known", () => {
    expect(assetsForLocale([untagged, german], undefined)).toEqual([untagged]);
  });
});
