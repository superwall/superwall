import { describe, expect, it } from "vitest";
import { scrollEnabledFor } from "../../src/config";

describe("scrollEnabledFor", () => {
  it("is the boolean itself on every platform", () => {
    expect(scrollEnabledFor(false, "ios")).toBe(false);
    expect(scrollEnabledFor(false, "android")).toBe(false);
    expect(scrollEnabledFor(false)).toBe(false);
    expect(scrollEnabledFor(true, "web")).toBe(true);
  });

  it("defaults to true when nothing is set", () => {
    expect(scrollEnabledFor(undefined, "ios")).toBe(true);
    expect(scrollEnabledFor(undefined)).toBe(true);
  });

  it("reads the platform's own value from a map", () => {
    const map = { ios: false, android: true };
    expect(scrollEnabledFor(map, "ios")).toBe(false);
    expect(scrollEnabledFor(map, "android")).toBe(true);
  });

  it("gives a platform the map does not name the default", () => {
    expect(scrollEnabledFor({ ios: false }, "android")).toBe(true);
    expect(scrollEnabledFor({ ios: false }, "web")).toBe(true);
    expect(scrollEnabledFor({}, "ios")).toBe(true);
  });

  it("gives a map the default while no platform is known", () => {
    expect(scrollEnabledFor({ ios: false, android: false })).toBe(true);
  });
});
