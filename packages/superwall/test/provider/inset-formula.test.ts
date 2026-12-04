import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const stylesheet = readFileSync(
  resolve(import.meta.dirname, "../../src/provider/insets.css"),
  "utf8",
);

const EDGES = ["top", "right", "bottom", "left"] as const;
type Edge = (typeof EDGES)[number];

const formulaOf = (edge: Edge): string => {
  const match = new RegExp(`--sw-safe-area-inset-${edge}:\\s*([^;]+);`).exec(stylesheet);
  if (!match) throw new Error(`insets.css declares no --sw-safe-area-inset-${edge}`);
  return match[1]!.replace(/\s+/g, " ").trim();
};

const insetOf = (edge: Edge, env: number, floor: number): number => {
  const expression = formulaOf(edge)
    .replaceAll(`env(safe-area-inset-${edge}, 0px)`, `${env}px`)
    .replaceAll(`var(--sw-safe-area-floor-${edge})`, `${floor}px`)
    .replace(/(\d+(?:\.\d+)?)px/g, "$1")
    .replace(/\bmax\(/g, "Math.max(")
    .replace(/\bmin\(/g, "Math.min(")
    .replace(/\bcalc\(/g, "(");
  if (!/^(?:Math\.max|Math\.min|[\d\s.+\-*/(),])+$/.test(expression)) {
    throw new Error(`unexpected term in --sw-safe-area-inset-${edge}: ${expression}`);
  }
  return new Function(`return ${expression};`)() as number;
};

describe("--sw-safe-area-inset-*", () => {
  it("uses the native 47px top of an iPhone 17e, not the 59px island floor", () => {
    expect(insetOf("top", 47, 59)).toBe(47);
  });

  it("uses env() on every edge where the host reports it, whether above or below the floor", () => {
    for (const edge of EDGES) {
      expect(insetOf(edge, 47, 59)).toBe(47);
      expect(insetOf(edge, 62, 44)).toBe(62);
      expect(insetOf(edge, 1, 34)).toBe(1);
      expect(insetOf(edge, 34, 34)).toBe(34);
    }
  });

  it("falls back to the floor where env() reads 0, as in the studio and Android web views", () => {
    for (const edge of EDGES) {
      expect(insetOf(edge, 0, 59)).toBe(59);
      expect(insetOf(edge, 0, 24)).toBe(24);
      expect(insetOf(edge, 0, 0)).toBe(0);
    }
  });

  it("never gives more than the old max(env, floor) did", () => {
    for (const edge of EDGES) {
      for (const env of [0, 1, 20, 47, 59, 62]) {
        for (const floor of [0, 20, 34, 44, 59, 84]) {
          expect(insetOf(edge, env, floor)).toBeLessThanOrEqual(Math.max(env, floor));
        }
      }
    }
  });
});
