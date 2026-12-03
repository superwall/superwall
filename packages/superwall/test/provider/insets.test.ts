import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const stylesheet = readFileSync(
  resolve(import.meta.dirname, "../../src/provider/insets.css"),
  "utf8",
);

type Floors = { top: string; right: string; bottom: string; left: string };

const EDGES = ["top", "right", "bottom", "left"] as const;

const WHERE = /:where\(((?:[^()]|\([^()]*\))*)\)/g;

const selectorsOf = (rules: CSSRuleList): string[] =>
  Array.from(rules).flatMap((rule) =>
    rule instanceof CSSMediaRule
      ? selectorsOf(rule.cssRules)
      : (rule as CSSStyleRule).selectorText.split(",").map((part) => part.trim()),
  );

const parsed = (): CSSRuleList => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  const rules = style.sheet!.cssRules;
  style.remove();
  return rules;
};

type Viewport = { width: number; height: number };

const PORTRAIT_PHONE: Viewport = { width: 402, height: 874 };
const LANDSCAPE_PHONE: Viewport = { width: 874, height: 402 };

const FEATURE = /^\((orientation|min-width):\s*([a-z]+|\d+px)\)$/;

const matchesMedia = (mediaText: string, { width, height }: Viewport): boolean =>
  mediaText.split(/\s+and\s+/).every((condition) => {
    const [, feature, value] = FEATURE.exec(condition.trim()) ?? [];
    if (feature === "orientation") return value === (width > height ? "landscape" : "portrait");
    if (feature === "min-width") return width >= Number.parseFloat(value!);
    throw new Error(`insets.test.ts cannot evaluate media condition: ${condition}`);
  });

const floorsFor = (attributes: Record<string, string>, viewport = PORTRAIT_PHONE): Floors => {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(attributes)) root.setAttribute(name, value);
  const declared = new Map<string, string>();
  const apply = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSMediaRule) {
        if (matchesMedia(rule.media.mediaText, viewport)) apply(rule.cssRules);
        continue;
      }
      const styleRule = rule as CSSStyleRule;
      if (!root.matches(styleRule.selectorText.replace(WHERE, "$1"))) continue;
      for (const edge of EDGES) {
        const value = styleRule.style.getPropertyValue(`--sw-safe-area-floor-${edge}`).trim();
        if (value) declared.set(edge, value);
      }
    }
  };
  try {
    apply(parsed());
  } finally {
    for (const name of Object.keys(attributes)) root.removeAttribute(name);
  }
  return Object.fromEntries(EDGES.map((edge) => [edge, declared.get(edge)])) as Floors;
};

const floors = (top: number, right: number, bottom: number, left: number): Floors => ({
  top: `${top}px`,
  right: `${right}px`,
  bottom: `${bottom}px`,
  left: `${left}px`,
});

const unknownPhone = { "data-sw-platform": "ios", "data-sw-idiom": "phone" };

describe("insets.css floors", () => {
  it("keeps every rule at bare :root specificity, so source order and the paywall's own :root win", () => {
    for (const selector of selectorsOf(parsed())) {
      expect(selector).toMatch(/^:root(:where\((?:[^()]|\([^()]*\))*\))?$/);
    }
  });

  it("gives a phone whose cutout is unknown the island floors", () => {
    expect(floorsFor(unknownPhone)).toEqual(floors(59, 0, 34, 0));
    expect(floorsFor({ ...unknownPhone, "data-sw-presentation": "fullscreen" })).toEqual(
      floors(59, 0, 34, 0),
    );
  });

  it("gives a phone whose cutout is unknown the island floors in landscape", () => {
    expect(floorsFor(unknownPhone, LANDSCAPE_PHONE)).toEqual(floors(0, 59, 21, 59));
  });

  it("drops the top floor of an unknown-cutout phone in a modal or drawer, and every floor in a popup", () => {
    expect(floorsFor({ ...unknownPhone, "data-sw-presentation": "modal" })).toEqual(
      floors(0, 0, 34, 0),
    );
    expect(floorsFor({ ...unknownPhone, "data-sw-presentation": "drawer" })).toEqual(
      floors(0, 0, 34, 0),
    );
    expect(floorsFor({ ...unknownPhone, "data-sw-presentation": "popup" })).toEqual(
      floors(0, 0, 0, 0),
    );
  });

  it("keeps portrait floors for a short drawer or modal on a portrait phone, though its viewport is wider than tall", () => {
    const shortDrawer = { width: 402, height: 393 };
    const shortModal = { width: 440, height: 430 };
    for (const cutout of ["island", "notch", undefined]) {
      const phone = cutout ? { ...unknownPhone, "data-sw-cutout": cutout } : unknownPhone;
      expect(floorsFor({ ...phone, "data-sw-presentation": "drawer" }, shortDrawer)).toEqual(
        floors(0, 0, 34, 0),
      );
      expect(floorsFor({ ...phone, "data-sw-presentation": "modal" }, shortModal)).toEqual(
        floors(0, 0, 34, 0),
      );
    }
  });

  it("keeps the landscape floors for a drawer on a phone held in landscape", () => {
    const island = {
      ...unknownPhone,
      "data-sw-cutout": "island",
      "data-sw-presentation": "drawer",
    };
    expect(floorsFor(island, { width: 874, height: 300 })).toEqual(floors(0, 59, 21, 59));
    expect(floorsFor(island, { width: 568, height: 320 })).toEqual(floors(0, 59, 21, 59));
  });

  it("keeps the floors of every cutout it knows", () => {
    const phone = (cutout: string) => ({ ...unknownPhone, "data-sw-cutout": cutout });
    expect(floorsFor(phone("island"))).toEqual(floors(59, 0, 34, 0));
    expect(floorsFor(phone("notch"))).toEqual(floors(44, 0, 34, 0));
    expect(floorsFor(phone("none"))).toEqual(floors(20, 0, 0, 0));
    expect(floorsFor(phone("strip"))).toEqual(floors(0, 0, 0, 0));
    expect(floorsFor(phone("notch"), LANDSCAPE_PHONE)).toEqual(floors(0, 44, 21, 44));
    expect(floorsFor(phone("none"), LANDSCAPE_PHONE)).toEqual(floors(20, 0, 0, 0));
  });

  it("keeps the floors of hosts that are not a phone", () => {
    expect(floorsFor({ "data-sw-platform": "ios" })).toEqual(floors(20, 0, 0, 0));
    expect(floorsFor({ "data-sw-platform": "ios", "data-sw-idiom": "tablet" })).toEqual(
      floors(24, 0, 20, 0),
    );
    expect(floorsFor({ "data-sw-platform": "ios", "data-sw-idiom": "desktop" })).toEqual(
      floors(0, 0, 0, 0),
    );
    expect(floorsFor({ "data-sw-platform": "android" })).toEqual(floors(24, 0, 0, 0));
    expect(floorsFor({ "data-sw-platform": "web" })).toEqual(floors(0, 0, 0, 0));
  });
});
