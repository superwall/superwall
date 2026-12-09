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

const dimRules = () =>
  animationRules().filter((rule) => rule.selector.startsWith("[data-sw-routes]:has("));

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
      expect(phasesOf(name).toSorted()).toEqual(["enter", "leave", "recede", "return"]);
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
    const names = [...forTransition("push"), ...dimRules()].flatMap((rule) =>
      rule.animation.split(",").map((one) => one.trim()),
    );

    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      for (const property of keyframeProperties(name)) {
        expect(["transform", "opacity"]).toContain(property);
      }
    }
    expect(css).not.toMatch(/box-shadow/);
    expect(css).not.toMatch(/filter:/);
  });

  it("dims the page behind a push with one overlay that travels with the top page", () => {
    const rules = dimRules();

    expect(rules.map((rule) => [phase(rule.selector), rule.animation]).toSorted()).toEqual([
      ["recede", "sw-push-dim"],
      ["return", "sw-push-undim"],
    ]);
    for (const rule of rules) {
      expect(rule.selector).toContain('[data-sw-transition="push"]');
      expect(rule.selector.endsWith("::before")).toBe(true);
    }
    expect(reducedMotionBlock).toMatch(
      /:has\(> \[data-sw-transition="push"\]\[data-sw-phase="return"\]\)::before \{[^}]*z-index: 2147483647;[^}]*pointer-events: none;/,
    );
    expect(css).not.toMatch(/z-index: -1/);
    expect(css).toMatch(/opacity: calc\(1 - var\(--sw-stack-dim, 0\.925\)\)/);
  });

  it("keeps the overlay's edge on the top page's edge, so it never covers the page on top", () => {
    const travel = (name: string): string[] => {
      const at = css.indexOf(`@keyframes ${name} {`);
      const body = css.slice(at, css.indexOf("\n}\n", at));
      return [...body.matchAll(/translateX\((-?\d+%?)\)/g)].map((match) => match[1]);
    };

    expect(travel("sw-push-enter")).toEqual(["100%"]);
    expect(travel("sw-push-dim")).toEqual(["0", "-100%"]);
    expect(travel("sw-push-leave")).toEqual(["0", "100%"]);
    expect(travel("sw-push-undim")).toEqual(["-100%", "0"]);
  });

  it("defaults the transition duration to TRANSITION_MS", () => {
    expect(TRANSITION_MS).toBe(350);
    expect(reducedMotionBlock).toMatch(
      new RegExp(`animation-duration: var\\(--sw-transition, ${TRANSITION_MS}ms\\)`),
    );
  });
});
