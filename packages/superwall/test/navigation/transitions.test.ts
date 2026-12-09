import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TRANSITION_MS } from "../../src/navigation/animation";

const css = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/navigation/routes.css"),
  "utf8",
);

/** The body of the prefers-reduced-motion guard, found by brace matching. */
const reducedMotionBlock = ((): string => {
  const at = css.indexOf("@media (prefers-reduced-motion: no-preference)");
  if (at === -1) throw new Error("routes.css no longer guards motion");
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error("unbalanced braces in routes.css");
})();

/** Every `animation-name:` rule, paired with the selector that applies it. */
const animationRules = (source = css): { selector: string; animation: string }[] => {
  const rules: { selector: string; animation: string }[] = [];
  const pattern = /([^{}]+)\{([^{}]*animation-name:[^{}]*)\}/g;
  for (const match of source.matchAll(pattern)) {
    const selector = match[1].replace(/\s+/g, " ").trim();
    const animation = /animation-name:\s*([^;]+)/.exec(match[2])?.[1].trim() ?? "";
    if (selector.startsWith("@")) continue;
    for (const one of selector.split(",")) rules.push({ selector: one.trim(), animation });
  }
  return rules;
};

/** The properties a `@keyframes` block sets, across all of its steps. */
const keyframeProperties = (name: string): string[] => {
  const at = css.indexOf(`@keyframes ${name} {`);
  if (at === -1) throw new Error(`routes.css has no @keyframes ${name}`);
  const open = css.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) {
      const body = css.slice(open + 1, i);
      return [...new Set([...body.matchAll(/([a-z-]+)\s*:/g)].map((match) => match[1]))];
    }
  }
  throw new Error("unbalanced braces in routes.css");
};

const forTransition = (name: string) =>
  animationRules().filter(
    (rule) =>
      rule.selector.startsWith("[data-sw-route]") &&
      rule.selector.includes(`[data-sw-transition="${name}"]`),
  );

/** Push's curve, as the linear() stops routes.css declares for it. */
const curve = ((): [number, number][] => {
  const body =
    /\[data-sw-transition="push"\]\[data-sw-phase\] \{\s*animation-timing-function: var\(\s*--sw-ease,\s*linear\(([^)]*)\)/.exec(
      reducedMotionBlock,
    )?.[1] ?? "";
  const stops = body.split(",").map((stop) => stop.trim().split(/\s+/));
  return stops.map(([value, at], index) => [
    at ? Number.parseFloat(at) / 100 : index === 0 ? 0 : 1,
    Number(value),
  ]);
})();

const ease = (progress: number): number => {
  for (let i = 1; i < curve.length; i++) {
    const [x1, y1] = curve[i];
    const [x0, y0] = curve[i - 1];
    if (progress <= x1) return y0 + ((y1 - y0) * (progress - x0)) / (x1 - x0);
  }
  return 1;
};

const NATIVE_PUSH: [number, number][] = [
  [51.8, 319.72],
  [68.4, 261.43],
  [85.1, 209.73],
  [101.8, 165.8],
  [118.5, 129.55],
  [135.2, 100.27],
  [151.8, 76.99],
  [168.5, 58.73],
  [185.1, 44.55],
  [201.8, 33.62],
  [218.5, 25.27],
  [235.1, 18.92],
  [251.8, 14.11],
  [268.5, 10.5],
  [285.1, 7.79],
  [301.8, 5.77],
  [318.5, 4.26],
  [335.1, 3.14],
  [351.8, 2.31],
  [368.5, 1.7],
  [385.1, 1.24],
  [401.8, 0.91],
  [418.4, 0.67],
];

const NATIVE_POP: [number, number][] = [
  [44.1, 75.8],
  [60.8, 134.64],
  [77.5, 187.12],
  [94.1, 231.89],
  [110.8, 268.93],
  [127.5, 298.92],
  [144.1, 322.78],
  [160.8, 341.53],
  [177.5, 356.11],
  [194.2, 367.35],
  [210.8, 375.95],
  [227.5, 382.49],
  [244.2, 387.44],
  [260.8, 391.16],
  [277.5, 393.96],
  [294.2, 396.05],
  [310.8, 397.6],
  [327.6, 398.76],
  [344.1, 399.61],
  [360.9, 400.25],
  [377.5, 400.71],
  [394.1, 401.06],
  [410.8, 401.31],
];

/** The largest gap in px from a native run, at the start delay that fits it best. */
const nativeGap = (samples: [number, number][], at: (progress: number) => number): number => {
  let best = Infinity;
  for (let delay = 0; delay <= 40; delay += 0.5) {
    const gap = Math.max(
      ...samples.map(([ms, native]) =>
        Math.abs(at(ease(Math.min(1, Math.max(0, (ms - delay) / TRANSITION_MS)))) - native),
      ),
    );
    best = Math.min(best, gap);
  }
  return best;
};

const phase = (selector: string): string | undefined =>
  /\[data-sw-phase="([a-z]+)"\]/.exec(selector)?.[1];

const phasesOf = (name: string): (string | undefined)[] =>
  forTransition(name).map((rule) => phase(rule.selector));

describe("routes.css keeps each transition's layers coherent", () => {
  it("fades one layer at a time — it names enter and leave, never recede or return", () => {
    // Two half-faded layers ghost over each other and wash out, since both
    // sets of content stay partly visible at once. Only the arriving route
    // (enter) or the departing one (leave) may animate.
    expect(phasesOf("fade").toSorted()).toEqual(["enter", "leave"]);
  });

  it("moves both layers for push and slide, which is what makes them read as one gesture", () => {
    for (const name of ["push", "slide"]) {
      expect([...new Set(phasesOf(name))].toSorted()).toEqual([
        "enter",
        "leave",
        "recede",
        "return",
      ]);
    }
  });

  it("moves one layer for shift and hides the other, so a funnel step never ghosts", () => {
    expect(phasesOf("shift").toSorted()).toEqual(["enter", "return"]);
    const hidden =
      /\[data-sw-transition="shift"\]\[data-sw-phase="recede"\],\s*\[data-sw-route\]\[data-sw-transition="shift"\]\[data-sw-phase="leave"\]\s*\{\s*visibility: hidden;/;
    expect(css).toMatch(hidden);
    expect(reducedMotionBlock).not.toMatch(hidden);
  });

  it("gives shift its own duration and easing, since it runs on opacity like fade", () => {
    expect(css).toMatch(
      /\[data-sw-transition="shift"\]\[data-sw-phase\][^{]*\{[^}]*--sw-transition-shift/s,
    );
    expect(css).toMatch(/--sw-ease-shift/);
  });

  it("names a phase on every animation rule, so none can leak across situations", () => {
    for (const rule of animationRules()) {
      expect(phase(rule.selector)).toBeDefined();
    }
  });

  it("uses only the four phases the router emits", () => {
    for (const rule of animationRules()) {
      expect(["enter", "recede", "leave", "return"]).toContain(phase(rule.selector));
    }
  });

  it("gives fade its own duration and easing, since opacity has no momentum", () => {
    expect(css).toMatch(
      /\[data-sw-transition="fade"\]\[data-sw-phase\][^{]*\{[^}]*--sw-transition-fade/s,
    );
    expect(css).toMatch(/--sw-ease-fade/);
  });

  it("declares every animation inside the prefers-reduced-motion guard", () => {
    const guarded = animationRules(reducedMotionBlock).map((rule) => rule.selector);

    expect(guarded.length).toBeGreaterThan(0);
    for (const rule of animationRules()) {
      expect(guarded).toContain(rule.selector);
    }
  });

  it("animates push only on transform and opacity, which composite without repainting the page", () => {
    const names = forTransition("push").flatMap((rule) =>
      rule.animation.split(",").map((one) => one.trim()),
    );

    expect(names.toSorted()).toEqual([
      "sw-push-cover",
      "sw-push-enter",
      "sw-push-leave",
      "sw-push-stack",
      "sw-push-unstack",
    ]);
    for (const name of names) {
      for (const property of keyframeProperties(name)) {
        expect(["transform", "opacity"]).toContain(property);
      }
    }
    expect(css).not.toMatch(/filter:/);
    expect(css).not.toMatch(/::before|::after/);
  });

  it("dims the page behind by fading it over black, read from the page's own --sw-stack-dim", () => {
    expect(keyframeProperties("sw-push-stack")).toEqual(["transform", "opacity"]);
    expect(css).toMatch(/opacity: var\(--sw-stack-dim, 0\.9\);/);
    expect(css).toMatch(/opacity: var\(--sw-from-opacity, var\(--sw-stack-dim, 0\.9\)\);/);
    expect(reducedMotionBlock).toMatch(
      /\[data-sw-routes\]:has\(\s*> \[data-sw-transition="push"\]\[data-sw-phase="recede"\],\s*> \[data-sw-transition="push"\]\[data-sw-phase="return"\]\s*\) \{\s*background-color: rgb\(from var\(--sw-background, Canvas\) 0 0 0\);/,
    );
    expect(css).not.toMatch(/z-index/);
  });

  it("skips the dim where the stack cannot turn black, so a light page never fades toward white", () => {
    expect(reducedMotionBlock).toMatch(
      /@supports not \(\(color: rgb\(from red 0 0 0\)\) and selector\(:has\(a\)\)\) \{\s*\[data-sw-route\]\[data-sw-transition="push"\] \{\s*--sw-stack-dim: 1;\s*\}\s*\}/,
    );
  });

  it("hides a page under the moving pair of a push back or replace, so only black shows through", () => {
    expect(reducedMotionBlock).toMatch(
      /\[data-sw-route\]\[data-sw-transition="push"\]\[data-sw-state="behind"\]:not\(\[data-sw-phase\]\):not\(\s*\[data-sw-settled\]\s*\) \{\s*visibility: hidden;\s*\}/,
    );
  });

  it("slides a page the replace covers over a still-receding page without fading it", () => {
    expect(reducedMotionBlock).toMatch(
      /\[data-sw-route\]\[data-sw-state="behind"\]\[data-sw-phase="recede"\]\s*~ \[data-sw-route\]\[data-sw-state="exiting"\]\[data-sw-transition="push"\]\[data-sw-phase="recede"\] \{\s*animation-name: sw-push-cover;/,
    );
    expect(keyframeProperties("sw-push-cover").toSorted()).toEqual(["opacity", "transform"]);
  });

  it("follows UIKit's push and pop to within 1.5px on a 402pt screen", () => {
    expect(curve.length).toBeGreaterThan(10);
    expect(nativeGap(NATIVE_PUSH, (progress) => 402 * (1 - progress))).toBeLessThanOrEqual(1.5);
    expect(nativeGap(NATIVE_POP, (progress) => 402 * progress)).toBeLessThanOrEqual(1.5);
  });

  it("keeps slide and the other transitions on the shared curve", () => {
    expect(reducedMotionBlock).toMatch(
      /\[data-sw-route\]\[data-sw-phase\] \{\s*animation-duration: var\(--sw-transition, 500ms\);\s*animation-timing-function: var\(--sw-ease, cubic-bezier\(0\.28, 0\.4, 0\.08, 1\)\);/,
    );
    expect(reducedMotionBlock).toMatch(/linear\(\s*0,\s*0\.019 2\.5%/);
  });

  it("gives the top page a static edge shadow, never an animated one", () => {
    expect(reducedMotionBlock).toMatch(
      /\[data-sw-transition="push"\]\[data-sw-phase="enter"\],\s*\[data-sw-route\]\[data-sw-transition="push"\]\[data-sw-phase="leave"\] \{\s*box-shadow: [^;]+;/,
    );
    for (const name of ["sw-push-enter", "sw-push-leave", "sw-push-stack", "sw-push-unstack"]) {
      expect(keyframeProperties(name)).not.toContain("box-shadow");
    }
  });

  it("rounds the top page only when --sw-push-radius asks for it", () => {
    expect(reducedMotionBlock).toMatch(/border-radius: var\(--sw-push-radius, 0\);/);
    expect(css.slice(0, css.indexOf("@media (prefers-reduced-motion"))).not.toMatch(
      /border-radius/,
    );
  });

  it("defaults the transition duration to TRANSITION_MS", () => {
    expect(TRANSITION_MS).toBe(500);
    expect(reducedMotionBlock).toMatch(
      new RegExp(`animation-duration: var\\(--sw-transition, ${TRANSITION_MS}ms\\)`),
    );
  });
});
