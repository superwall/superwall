// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { it, expect, afterEach, vi } from "vitest";
import { build } from "vite";
import { fontCopy, hostedFonts } from "../../src/build/fonts";
import { sha256, type SnapshotAsset } from "../../src/build/assets";
import type { MediaReport } from "../../src/build/optimize";

vi.mock("woff2-encoder", async () => ({
  compress: vi.fn(
    (await vi.importActual<typeof import("woff2-encoder")>("woff2-encoder")).compress,
  ),
}));
const source = fileURLToPath(
  new URL("./fixture/superwall/paywalls/font/assets/box.ttf", import.meta.url),
);
const file: SnapshotAsset = {
  path: source,
  fileName: "box.ttf",
  mime: "font/ttf",
  bytes: fs.statSync(source).size,
  sha256: sha256(fs.readFileSync(source)),
};
const cache = fs.mkdtempSync(path.join(os.tmpdir(), "font-copy-"));
const report: MediaReport = { optimized: [], warnings: [] };
afterEach(() => {
  fs.rmSync(cache, { recursive: true, force: true });
  report.optimized.length = 0;
  report.warnings.length = 0;
});

it("recovers from a truncated cache entry without emitting it", async () => {
  const copy = await fontCopy(file, cache, report);
  expect(copy).toBeDefined();
  fs.truncateSync(copy!.path, 12);
  expect(await fontCopy(file, cache, report)).toBeUndefined();
  expect(fs.existsSync(copy!.path)).toBe(false);
  expect(await fontCopy(file, cache, report)).toEqual(copy);
});

it("leaves oversized files, wrong signatures, missing files and negligible savings alone", async () => {
  expect(await fontCopy({ ...file, bytes: 17 * 1024 * 1024 }, cache, report)).toBeUndefined();
  expect(
    await fontCopy({ ...file, path: fileURLToPath(import.meta.url) }, cache, report),
  ).toBeUndefined();
  expect(await fontCopy({ ...file, path: source + ".missing" }, cache, report)).toBeUndefined();
  expect(report.warnings).toHaveLength(1);
  const codec = await import("woff2-encoder");
  vi.mocked(codec.compress).mockResolvedValueOnce(new Uint8Array(file.bytes - 1));
  expect(await fontCopy(file, cache, report)).toBeUndefined();
  expect(report.optimized).toEqual([]);
});

it("leaves local(), alternate sources, tech() and broken files in place", async () => {
  const base = "https://assets.test";
  fs.mkdirSync(cache, { recursive: true });
  const entry = path.join(cache, "main.css");
  const url = base + "/box.ttf";
  fs.writeFileSync(
    entry,
    `@font-face{font-family:a;src:local("a")}
 @font-face{font-family:b;src:url(${url}),url(https://other.test/x.woff2)}
 @font-face{font-family:c;src:url(${url}) tech(variations)}
 @font-face{font-family:d;src:url(${url})}`,
  );
  const asset = { ...file, path: source + ".missing" };
  const collected = {
    assets: [asset],
    routes: { "*": [{ url, as: "font" as const }] },
    externalSources: [],
  };
  await build({
    root: cache,
    configFile: false,
    logLevel: "silent",
    plugins: [hostedFonts(base, cache, () => collected, report)],
    build: { write: false, rollupOptions: { input: entry } },
  });
  expect(report.warnings).toHaveLength(1);
  expect(collected.routes["*"][0].url).toBe(url);
  expect(collected.assets).toEqual([asset]);
});
