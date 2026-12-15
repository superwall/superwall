// @vitest-environment node
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ASSET_EXTENSIONS,
  alwaysHosted,
  assetFileName,
  assetLocale,
  collectAssets,
  injectRouteAssets,
  mimeFor,
  misplacedAssets,
  preloadAs,
  sha256,
  type CollectedAssets,
  type SnapshotAsset,
} from "../../src/build/assets";
import type { DiscoveredSurface } from "../../src/discover";

describe("asset classification", () => {
  it("maps extensions to MIME types and falls back to octet-stream", () => {
    expect(mimeFor("hero.PNG")).toBe("image/png");
    expect(mimeFor("song.mp3")).toBe("audio/mpeg");
    expect(mimeFor("model.unknown")).toBe("application/octet-stream");
  });

  it("chooses a preload kind by MIME family", () => {
    expect(preloadAs("image/webp")).toBe("image");
    expect(preloadAs("video/mp4")).toBe("video");
    expect(preloadAs("audio/aac")).toBe("audio");
    expect(preloadAs("font/woff2")).toBe("font");
    expect(preloadAs("application/zip")).toBeUndefined();
  });

  it("always hosts media and fonts, whatever their size", () => {
    expect(alwaysHosted("/x/clip.MP4")).toBe(true);
    expect(alwaysHosted("/x/type.woff2")).toBe(true);
    expect(alwaysHosted("/x/icon.png")).toBe(false);
  });
});

describe("asset import declarations", () => {
  const declarations = readFileSync(path.resolve(__dirname, "../../src/assets.d.ts"), "utf8");
  const declared = new Set(
    [...declarations.matchAll(/declare module "\*(\.[a-z0-9]+)"/g)].map((match) => match[1]),
  );
  const undeclared = new Set([".wasm"]);

  it("declares a module for every extension the build hosts", () => {
    const missing = ASSET_EXTENSIONS.filter(
      (extension) => !declared.has(extension) && !undeclared.has(extension),
    );
    expect(missing).toEqual([]);
  });

  it("covers the always-hosted extensions as well as the MIME map", () => {
    expect(ASSET_EXTENSIONS).toContain(".m4a");
    expect(ASSET_EXTENSIONS.filter((extension) => alwaysHosted(`x${extension}`))).toContain(
      ".wasm",
    );
    expect(new Set(ASSET_EXTENSIONS).size).toBe(ASSET_EXTENSIONS.length);
  });

  it("declares bare .wasm only through ?url", () => {
    expect(declared.has(".wasm")).toBe(false);
    expect(declarations).toContain('declare module "*.wasm?url"');
  });
});

const surface = (dir: string): DiscoveredSurface => ({
  kind: "paywall",
  id: "pro",
  dir,
  configFile: path.join(dir, "config.ts"),
  routes: [
    { name: "index", file: path.join(dir, "app/index.tsx") },
    { name: "plans", file: path.join(dir, "app/plans.tsx") },
  ],
  messages: [],
  diagnostics: [],
});

const asset = (file: string, mime = "image/png"): SnapshotAsset => ({
  fileName: path.basename(file),
  sha256: "x",
  bytes: 1,
  mime,
  path: file,
});

describe("misplacedAssets", () => {
  const superwallDir = "/app/superwall";
  const pro = surface("/app/superwall/paywalls/pro");

  it("accepts files under any assets/ directory, node_modules, and files outside the project", () => {
    expect(
      misplacedAssets(
        [
          asset("/app/superwall/assets/hero.png"),
          asset("/app/superwall/paywalls/pro/assets/hero.png"),
          asset("/app/superwall/node_modules/pkg/hero.png"),
          asset("/elsewhere/hero.png"),
        ],
        superwallDir,
        pro,
      ),
    ).toBeUndefined();
  });

  it("judges an optimized copy by the file it was made from", () => {
    const cached = "/app/superwall/.superwall/media/abc.png";
    expect(
      misplacedAssets(
        [{ ...asset(cached), source: "/app/superwall/assets/hero.png" }],
        superwallDir,
        pro,
      ),
    ).toBeUndefined();
    expect(
      misplacedAssets(
        [{ ...asset(cached), source: "/app/superwall/paywalls/pro/app/hero.png" }],
        superwallDir,
        pro,
      ),
    ).toContain("  paywalls/pro/app/hero.png\n");
  });

  it("names a single stray in the singular", () => {
    expect(misplacedAssets([asset("/app/superwall/paywalls/pro/app/hero.png")], superwallDir, pro))
      .toBe(`This file is hosted as an asset, so it has to live in an assets/ directory:
  paywalls/pro/app/hero.png
Move it to assets/ (shared by every surface) or paywalls/pro/assets/.`);
  });

  it("names several strays in the plural", () => {
    expect(
      misplacedAssets(
        [
          asset("/app/superwall/paywalls/pro/app/hero.png"),
          asset("/app/superwall/components/bg.png"),
        ],
        superwallDir,
        pro,
      ),
    ).toBe(`These files are hosted as assets, so they have to live in an assets/ directory:
  paywalls/pro/app/hero.png
  components/bg.png
Move them to assets/ (shared by every surface) or paywalls/pro/assets/.`);
  });
});

describe("injectRouteAssets", () => {
  it("leaves a document alone when nothing is hosted", () => {
    expect(injectRouteAssets("<html></html>", {})).toBe("<html></html>");
  });

  it("places the route map before </body>, escaping angle brackets", () => {
    const html = injectRouteAssets("<html><body><div></div></body></html>", {
      index: [{ url: "https://cdn/x</script>.png", as: "image" }],
    });
    expect(html).toContain('<script type="application/json" id="sw-route-assets">');
    expect(html).toContain("\\u003c/script>.png");
    expect(html.indexOf("sw-route-assets")).toBeLessThan(html.indexOf("</body>"));
  });

  it("appends the map when there is no body", () => {
    expect(injectRouteAssets("<div></div>", { "*": [{ url: "u", as: "font" }] })).toMatch(
      /^<div><\/div><script/,
    );
  });
});

type Bundle = Parameters<
  Extract<ReturnType<typeof collectAssets>["generateBundle"], (...args: never[]) => unknown>
>[1];

const imageAsset = (fileName: string, ...originals: string[]): Bundle[string] => ({
  type: "asset",
  fileName,
  source: new Uint8Array([fileName.length]),
  originalFileNames: originals,
  name: undefined,
  names: [],
  originalFileName: null,
  needsCodeReference: false,
});

const runCollect = (
  assetBaseUrl: string | undefined,
  graph: Record<string, string[]>,
  locales: readonly string[] = [],
  extra: Bundle = {},
) => {
  const root = "/app/superwall/.superwall/entries/paywall/pro";
  const pro = surface("/app/superwall/paywalls/pro");
  let collected: CollectedAssets | undefined;
  const plugin = collectAssets(root, "/app/superwall", pro, assetBaseUrl, locales, (value) => {
    collected = value;
  });
  const bundle: Bundle = {
    "hero.png": {
      type: "asset",
      fileName: "hero.png",
      source: new Uint8Array([1, 2, 3]),
      originalFileNames: ["../../../../assets/hero.png"],
      name: undefined,
      names: [],
      originalFileName: null,
      needsCodeReference: false,
    },
    "clip.mp4": {
      type: "asset",
      fileName: "clip.mp4",
      source: "video-bytes",
      originalFileNames: [],
      name: undefined,
      names: [],
      originalFileName: null,
      needsCodeReference: false,
    },
    "data.json": {
      type: "asset",
      fileName: "data.json",
      source: "{}",
      originalFileNames: ["../../../../paywalls/pro/assets/data.json"],
      name: undefined,
      names: [],
      originalFileName: null,
      needsCodeReference: false,
    },
    ...extra,
  };
  const context = {
    getModuleInfo: (id: string) => {
      const imported = graph[id];
      return imported === undefined
        ? null
        : { importedIds: imported, dynamicallyImportedIds: [] as string[] };
    },
    getModuleIds: () => Object.keys(graph)[Symbol.iterator](),
  };
  const generate = plugin.generateBundle;
  if (typeof generate !== "function") throw new Error("plugin has no generateBundle");
  Reflect.apply(generate, context, [{}, bundle, false]);
  if (!collected) throw new Error("plugin never reported");
  return collected;
};

describe("collectAssets", () => {
  const index = "/app/superwall/paywalls/pro/app/index.tsx";
  const plans = "/app/superwall/paywalls/pro/app/plans.tsx";

  it("attributes reachable assets to their routes and the rest to every route", () => {
    const collected = runCollect("https://cdn", {
      [index]: [
        "/app/superwall/assets/hero.png?used",
        "/app/superwall/paywalls/pro/assets/data.json",
      ],
      [plans]: [index],
    });

    expect(collected.assets.map((one) => [one.fileName, one.mime, one.path])).toEqual([
      ["hero.png", "image/png", "/app/superwall/assets/hero.png"],
      ["clip.mp4", "video/mp4", "clip.mp4"],
      ["data.json", "application/octet-stream", "/app/superwall/paywalls/pro/assets/data.json"],
    ]);
    expect(collected.routes).toEqual({
      index: [{ url: "https://cdn/hero.png", as: "image" }],
      plans: [{ url: "https://cdn/hero.png", as: "image" }],
      "*": [{ url: "https://cdn/clip.mp4", as: "video" }],
    });
    expect(collected.misplaced).toBeUndefined();
  });

  it("lists every route with nothing to preload when nothing is hosted", () => {
    // Still a route map: a capture reads it to learn which pages exist, which
    // is true whether or not any of them preload something.
    const collected = runCollect(undefined, { [index]: ["/app/superwall/assets/hero.png"] });
    expect(collected.routes).toEqual({ index: [], plans: [] });
    expect(collected.misplaced).toBeUndefined();
  });
});

describe("assetLocale", () => {
  const dir = "/app/superwall";
  const locales = ["de", "en", "pt-BR"];

  it("reads a locale from the folder an asset sits in under assets/", () => {
    expect(assetLocale(`${dir}/assets/de/1.jpg`, dir, locales)).toBe("de");
    expect(assetLocale(`${dir}/paywalls/pro/assets/pager/pt-br/1.jpg`, dir, locales)).toBe("pt-BR");
  });

  it("reads a locale from a suffix on the file name", () => {
    expect(assetLocale(`${dir}/assets/pager/1.de.jpg`, dir, locales)).toBe("de");
    expect(assetLocale(`${dir}/assets/hero@2x.PT-BR.png`, dir, locales)).toBe("pt-BR");
  });

  it("prefers the file's own suffix over the folder, and the innermost folder over outer ones", () => {
    expect(assetLocale(`${dir}/assets/de/1.en.jpg`, dir, locales)).toBe("en");
    expect(assetLocale(`${dir}/assets/de/en/1.jpg`, dir, locales)).toBe("en");
  });

  it("tags nothing a catalog locale does not name", () => {
    expect(assetLocale(`${dir}/assets/fr/1.jpg`, dir, locales)).toBeUndefined();
    expect(assetLocale(`${dir}/assets/pager/1.jpg`, dir, locales)).toBeUndefined();
    expect(assetLocale(`${dir}/assets/hero.v2.png`, dir, locales)).toBeUndefined();
  });

  it("leaves a file named after a locale untagged, like a language picker's flag", () => {
    expect(assetLocale(`${dir}/assets/flags/de.png`, dir, locales)).toBeUndefined();
  });

  it("ignores folders above assets/, so a surface named like a locale is not a tag", () => {
    expect(assetLocale(`${dir}/paywalls/de/assets/1.jpg`, dir, locales)).toBeUndefined();
  });

  it("tags nothing outside the project, in node_modules, or without catalogs", () => {
    expect(assetLocale("/elsewhere/assets/de/1.jpg", dir, locales)).toBeUndefined();
    expect(assetLocale(`${dir}/node_modules/kit/assets/de/1.jpg`, dir, locales)).toBeUndefined();
    expect(assetLocale(`${dir}/assets/de/1.jpg`, dir, [])).toBeUndefined();
  });
});

describe("collectAssets with locale catalogs", () => {
  const index = "/app/superwall/paywalls/pro/app/index.tsx";

  it("tags each locale's image with its locale and leaves the rest untagged", () => {
    const collected = runCollect(
      "https://cdn",
      {
        [index]: [
          "/app/superwall/assets/hero.png",
          "/app/superwall/assets/pager/de/1.jpg",
          "/app/superwall/assets/pager/1.en.jpg",
        ],
      },
      ["de", "en"],
      {
        "de-1.jpg": imageAsset("de-1.jpg", "../../../../assets/pager/de/1.jpg"),
        "en-1.jpg": imageAsset("en-1.jpg", "../../../../assets/pager/1.en.jpg"),
      },
    );

    expect(collected.routes["index"]).toEqual([
      { url: "https://cdn/hero.png", as: "image" },
      { url: "https://cdn/de-1.jpg", as: "image", locale: "de" },
      { url: "https://cdn/en-1.jpg", as: "image", locale: "en" },
    ]);
  });

  it("tags an unattributed asset in the shared list too", () => {
    const collected = runCollect("https://cdn", { [index]: [] }, ["de"], {
      "de-1.jpg": imageAsset("de-1.jpg", "../../../../assets/de/1.jpg"),
    });

    expect(collected.routes["*"]).toContainEqual({
      url: "https://cdn/de-1.jpg",
      as: "image",
      locale: "de",
    });
  });

  it("leaves one file shared by two locales untagged, so neither locale misses it", () => {
    const collected = runCollect("https://cdn", { [index]: [] }, ["de", "en"], {
      "same.jpg": imageAsset(
        "same.jpg",
        "../../../../assets/de/1.jpg",
        "../../../../assets/en/1.jpg",
      ),
    });

    expect(collected.routes["*"]).toContainEqual({ url: "https://cdn/same.jpg", as: "image" });
  });

  it("keeps the tag when every source of a deduplicated file names the same locale", () => {
    const collected = runCollect("https://cdn", { [index]: [] }, ["de"], {
      "same.jpg": imageAsset(
        "same.jpg",
        "../../../../assets/de/1.jpg",
        "../../../../assets/de/2.jpg",
      ),
    });

    expect(collected.routes["*"]).toContainEqual({
      url: "https://cdn/same.jpg",
      as: "image",
      locale: "de",
    });
  });
});

describe("assetFileName", () => {
  it("content-addresses an asset, and falls back to rollup's hash without content", () => {
    expect(assetFileName({ source: "hero" })).toBe(`${sha256("hero")}[extname]`);
    expect(assetFileName({ source: new Uint8Array([1, 2]) })).toBe(
      `${sha256(new Uint8Array([1, 2]))}[extname]`,
    );
    expect(assetFileName({})).toBe("[hash][extname]");
  });
});
