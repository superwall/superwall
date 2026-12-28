import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const fromHere = createRequire(import.meta.url);
const fromJsdom = createRequire(fromHere.resolve("jsdom"));

const versionOf = (name: string, from: NodeJS.Require): string => {
  const entry = from.resolve(name);
  const folder = path.join("node_modules", name);
  const root = entry.slice(0, entry.lastIndexOf(folder) + folder.length);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
    version: string;
  };
  return manifest.version;
};

const atLeast = (version: string, floor: readonly [number, number, number]) => {
  const parts = version.split(".").map((part) => Number.parseInt(part, 10));
  for (let index = 0; index < floor.length; index++) {
    const have = parts[index] ?? 0;
    if (have !== floor[index]) return have > floor[index]!;
  }
  return true;
};

describe("dependencies", () => {
  it("resolves a parse5 through jsdom outside GHSA-wp8c-jm64-5g84 (fixed in 8.1.1)", () => {
    const version = versionOf("parse5", fromJsdom);
    expect(atLeast(version, [8, 1, 1]), `parse5 ${version}`).toBe(true);
  });

  it("resolves a postcss outside GHSA-r28c-9q8g-f849 and GHSA-fxqj-rqcc-2cmp (fixed in 8.5.23)", () => {
    const version = versionOf("postcss", fromHere);
    expect(atLeast(version, [8, 5, 23]), `postcss ${version}`).toBe(true);
  });

  it("resolves a sharp outside GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c and GHSA-wq5f-xc86-pv6w (fixed in 0.35.5)", () => {
    const version = versionOf("sharp", fromHere);
    expect(atLeast(version, [0, 35, 5]), `sharp ${version}`).toBe(true);
  });
});
