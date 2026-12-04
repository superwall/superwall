import { afterEach, describe, expect, it, vi } from "vitest";
import { platformOfDevice } from "../../src/config";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("platformOfDevice", () => {
  it.each([
    ["iOS", "ios"],
    ["macOS", "ios"],
    ["Android", "android"],
    ["web", "web"],
  ] as const)("reads %s as %s", (platform, expected) => {
    expect(platformOfDevice({ platform })).toBe(expected);
  });

  it("has no platform outside a browser until the host reports one", () => {
    expect(platformOfDevice({})).toBeUndefined();
    expect(platformOfDevice({ platform: 7 })).toBeUndefined();
    expect(platformOfDevice({ platform: "tvOS" })).toBeUndefined();
  });

  it("falls back to the platform the page URL announces", () => {
    vi.stubGlobal("window", { location: { search: "?platform=macos" } });
    expect(platformOfDevice({})).toBe("ios");
    expect(platformOfDevice({ platform: "Android" })).toBe("android");
  });

  it("ignores a URL without a platform", () => {
    vi.stubGlobal("window", { location: { search: "?paywall=drawer" } });
    expect(platformOfDevice({})).toBeUndefined();
  });
});
