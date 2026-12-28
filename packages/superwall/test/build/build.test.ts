// @vitest-environment node
import { createHash } from "node:crypto";
import { brotliCompressSync, constants } from "node:zlib";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { build as viteBuild, parseAst as rollupParse } from "vite";
import {
  buildSnapshot,
  rewriteConfigProducts,
  type BuiltSnapshot,
  type SnapshotAsset,
} from "../../src/build";
import { discoverProject } from "../../src/discover";
import { buildStudioProject } from "../../src/preview/project";
import { attachSurfaceDetails, surfaceDetailsFrom } from "../../src/preview/device";

vi.mock("vite", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vite")>();
  return { ...actual, build: vi.fn(actual.build) };
});

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixture");
const BASE = "https://user-content.test/user-content/hl/42";

const sha256 = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const project = () => discoverProject(FIXTURE);

const PHOTOS = ["oversized/assets/photo.jpg", "oversized-stray/components/photo.jpg"].map((file) =>
  path.join(FIXTURE, "superwall/paywalls", file),
);

beforeAll(async () => {
  const photo = await sharp({
    create: {
      width: 3200,
      height: 2000,
      channels: 3,
      background: { r: 90, g: 140, b: 200 },
      noise: { type: "gaussian", mean: 128, sigma: 30 },
    },
  })
    .jpeg({ quality: 95 })
    .toBuffer();
  for (const file of PHOTOS) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, photo);
  }
}, 60_000);

afterAll(() => {
  for (const file of PHOTOS) fs.rmSync(file, { force: true });
});
const surface = (id = "demo") => {
  const found = project().surfaces.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`fixture lost its ${id} paywall`);
  return found;
};

const byName = (assets: readonly SnapshotAsset[], base: string): SnapshotAsset => {
  const found = assets.find((asset) => path.basename(asset.path) === base);
  if (!found) throw new Error(`no emitted asset for ${base} — got ${assets.map((a) => a.path)}`);
  return found;
};

const routeAssets = (
  html: string,
): Record<string, { url: string; as: string; locale?: string }[]> => {
  const match = /<script type="application\/json" id="sw-route-assets">(.*?)<\/script>/s.exec(html);
  return match?.[1] ? JSON.parse(match[1]) : {};
};

const markup = (html: string): string =>
  html
    .replace(/(<script\b[^>]*>)[\s\S]*?(<\/script>)/g, "$1$2")
    .replace(/(<style\b[^>]*>)[\s\S]*?(<\/style>)/g, "$1$2");

const externalTags = (html: string) => {
  const tags = markup(html);
  return {
    scripts: [...tags.matchAll(/<script[^>]*\ssrc=/g)].length,
    stylesheets: [...tags.matchAll(/<link[^>]*rel="stylesheet"/g)].length,
    modulepreloads: [...tags.matchAll(/modulepreload/g)].length,
  };
};

describe("hosted assets", () => {
  let built: BuiltSnapshot;

  beforeAll(async () => {
    built = await buildSnapshot(project(), surface(), { assetBaseUrl: BASE });
  }, 120_000);

  it("emits every asset over the inline limit, named by the sha256 of its bytes", () => {
    expect(built.assets.map((asset) => path.basename(asset.path)).toSorted()).toEqual([
      "bg.png",
      "clip.mp4",
      "hero.png",
      "hero.riv",
      "spinner.lottie",
      "tiny.mp4",
    ]);

    for (const asset of built.assets) {
      const digest = sha256(asset.path);
      expect(asset.sha256).toBe(digest);
      expect(asset.fileName).toBe(`${digest}${path.extname(asset.path)}`);
      expect(asset.bytes).toBe(fs.statSync(asset.path).size);
    }
    expect(built.assetBytes).toBe(built.assets.reduce((total, asset) => total + asset.bytes, 0));
  });

  it("mounts the provider and nothing else, so a snapshot carries no simulation", () => {
    const entry = fs.readFileSync(
      path.join(FIXTURE, "superwall", ".superwall", "entries", "paywall", "demo", "entry.jsx"),
      "utf8",
    );
    expect(entry).toContain('import { SuperwallProvider } from "superwall";');
    expect(entry).toContain('import { mergeMessages } from "superwall/internal";');
    expect(entry).toContain("<SuperwallProvider config={config}>");
    expect(entry).not.toContain("PreviewHost");
    for (const trace of [
      "__swPreviewApply",
      "sw_preview",
      "superwall-studio",
      "MockSuperwallTransport",
    ]) {
      expect(built.html).not.toContain(trace);
    }
  });

  it("carries the mime type each asset will be served with", () => {
    expect(byName(built.assets, "hero.png").mime).toBe("image/png");
    expect(byName(built.assets, "clip.mp4").mime).toBe("video/mp4");
    expect(byName(built.assets, "bg.png").mime).toBe("image/png");
    expect(byName(built.assets, "spinner.lottie").mime).toBe("application/zip");
    expect(byName(built.assets, "hero.riv").mime).toBe("application/octet-stream");
  });

  it("hosts player payloads vite has never heard of, at any size", () => {
    const lottie = byName(built.assets, "spinner.lottie");
    const rive = byName(built.assets, "hero.riv");

    for (const asset of [lottie, rive]) {
      expect(asset.bytes).toBeLessThan(32 * 1024);
      expect(asset.fileName).toBe(`${sha256(asset.path)}${path.extname(asset.path)}`);
      expect(built.html).toContain(`${BASE}/${asset.fileName}`);
    }
    expect(built.html).not.toContain("data:application/zip");
    expect(built.html).not.toContain("data:application/octet-stream");
  });

  it("leaves exotic payloads out of the prefetch map — the SDK manifest pre-caches them", () => {
    const routes = routeAssets(built.html);
    const exotic = [
      byName(built.assets, "spinner.lottie").fileName,
      byName(built.assets, "hero.riv").fileName,
    ];

    const prefetched = Object.values(routes).flatMap((list) => list.map((item) => item.url));
    for (const fileName of exotic) {
      expect(prefetched).not.toContain(`${BASE}/${fileName}`);
    }
  });

  it("bakes absolute URLs into the document — a relative one would resolve against the host page", () => {
    for (const asset of built.assets) {
      expect(built.html).toContain(`${BASE}/${asset.fileName}`);
    }
    expect(built.html).not.toMatch(/src="\.\/[a-f0-9]{64}\./);
  });

  it("still inlines anything under the limit", () => {
    expect(built.html).toContain("data:image/svg+xml");
    expect(built.assets.some((asset) => asset.path.endsWith("spark.svg"))).toBe(false);
  });

  it("ships one file: no external script, stylesheet, or modulepreload survives", () => {
    expect(externalTags(built.html)).toEqual({
      scripts: 0,
      stylesheets: 0,
      modulepreloads: 0,
    });
    expect(fs.existsSync(built.htmlFile)).toBe(true);
  });

  it("maps each screen to the assets that screen needs", () => {
    const routes = routeAssets(built.html);
    const hero = byName(built.assets, "hero.png");
    const clip = byName(built.assets, "clip.mp4");
    const tiny = byName(built.assets, "tiny.mp4");
    const bg = byName(built.assets, "bg.png");

    expect(routes["index"]).toEqual([{ url: `${BASE}/${hero.fileName}`, as: "image" }]);
    expect(routes["offer"]).toEqual([
      { url: `${BASE}/${clip.fileName}`, as: "video" },
      { url: `${BASE}/${tiny.fileName}`, as: "video" },
    ]);
    expect(routes["*"]).toEqual([{ url: `${BASE}/${bg.fileName}`, as: "image" }]);
  });

  it("hosts video at any size — a data URI can never serve a Range request", () => {
    const tiny = byName(built.assets, "tiny.mp4");

    expect(tiny.bytes).toBeLessThan(32 * 1024);
    expect(built.html).toContain(`${BASE}/${tiny.fileName}`);
    expect(built.html).not.toContain("data:video/mp4;base64,");
  });

  it("bundles the layout and every message catalog the surface inherits", () => {
    expect(built.html).toContain("demo-shell");
    expect(built.html).toContain("Demo paywall");
    expect(built.html).toContain("Muro de pago");
    expect(built.html).toContain("Demo");
  });

  it("is content-addressed over the finished document", () => {
    expect(built.snapshotId).toBe(createHash("sha256").update(built.html).digest("hex"));
    expect(built.bytes).toBe(Buffer.byteLength(built.html));
  });
});

describe("assets scoped to a locale", () => {
  it("tags each image with the catalog locale its folder or suffix names, and nothing else", async () => {
    const built = await buildSnapshot(project(), surface("localized"), { assetBaseUrl: BASE });
    const url = (relative: string) => {
      const found = built.assets.find((asset) => asset.path.endsWith(relative));
      if (!found) throw new Error(`no emitted asset for ${relative}`);
      return `${BASE}/${found.fileName}`;
    };

    expect(built.locales).toEqual(["de", "en"]);
    expect(routeAssets(built.html)["index"]).toEqual(
      expect.arrayContaining([
        { url: url("assets/de/pager.jpg"), as: "image", locale: "de" },
        { url: url("assets/pager.en.jpg"), as: "image", locale: "en" },
        { url: url("assets/pager/pager.jpg"), as: "image" },
      ]),
    );
    expect(routeAssets(built.html)["index"]).toHaveLength(3);
  }, 120_000);
});

describe("the assets/ convention", () => {
  it("refuses to host a file that is not in an assets/ directory", async () => {
    const failure = await buildSnapshot(project(), surface("stray"), {
      assetBaseUrl: BASE,
    }).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    expect(failure).toBeDefined();
    expect(failure).toContain("paywalls/stray/components/wide.png");
    expect(failure).toContain("assets/ (shared by every surface)");
    expect(failure).toContain("paywalls/stray/assets/");
  });

  it("says nothing about assets small enough to inline, wherever they sit", async () => {
    const built = await buildSnapshot(project(), surface("tiny"), { assetBaseUrl: BASE });

    expect(built.assets).toEqual([]);
    expect(built.html).toContain("data:image/svg+xml");
  });

  it("does not apply when nothing is hosted in the first place", async () => {
    const built = await buildSnapshot(project(), surface("stray"));

    expect(built.assets).toEqual([]);
    expect(built.html).toContain("data:image/png;base64,");
  });
}, 180_000);

describe("without a host to serve from", () => {
  let built: BuiltSnapshot;

  beforeAll(async () => {
    built = await buildSnapshot(project(), surface());
  }, 120_000);

  it("inlines everything and emits nothing", () => {
    expect(built.assets).toEqual([]);
    expect(built.assetBytes).toBe(0);
    expect(built.html).toContain("data:image/png;base64,");
    expect(built.html).toContain("data:video/mp4;base64,");
  });

  it("still names its routes, with nothing to prefetch for them", () => {
    expect(markup(built.html)).toContain("sw-route-assets");
    expect(routeAssets(built.html)).toEqual({ index: [], offer: [] });
  });

  it("is still one self-contained file", () => {
    expect(externalTags(built.html)).toEqual({
      scripts: 0,
      stylesheets: 0,
      modulepreloads: 0,
    });
    expect(built.html).not.toContain("https://user-content.test");
  });
});

describe("the externality scan", () => {
  it("finds nothing in a self-contained project — not the framework, not node_modules", async () => {
    const built = await buildSnapshot(project(), surface());

    expect(built.externalSources).toEqual([]);
  }, 120_000);
});

describe("build artifacts", () => {
  it("stay inside superwallDir, where dedupe can see the project's own install", async () => {
    const discovered = project();
    const built = await buildSnapshot(discovered, surface("tiny"));

    expect(discovered.superwallDir).toBe(path.join(FIXTURE, "superwall"));
    expect(built.htmlFile.startsWith(path.join(discovered.superwallDir, ".superwall"))).toBe(true);
    expect(
      fs.existsSync(path.join(discovered.superwallDir, ".superwall/entries/paywall/tiny")),
    ).toBe(true);
    expect(fs.existsSync(path.join(FIXTURE, ".superwall"))).toBe(false);
  }, 120_000);
});

describe("background is carried onto the snapshot", () => {
  it("returns the resolved light and dark colors and paints the document", async () => {
    const built = await buildSnapshot(project(), surface("demo"), {});
    expect(built.background).toEqual({ light: "#ffffff", dark: "#0d0f12" });
    expect(built.html).toContain('style="background-color:#ffffff"');
  });

  it("leaves a paywall with no background untouched", async () => {
    const built = await buildSnapshot(project(), surface("basic"), {});
    expect(built.background).toBeUndefined();
    const htmlTag = /<html[^>]*>/.exec(built.html)?.[0] ?? "";
    expect(htmlTag).not.toContain("style");
  });
});

const stripeIsPresent = (html: string) =>
  html.includes("js.stripe.com") || html.includes("checkout-sheet-wrapper");

describe("checkout is bundled only where it is asked for", () => {
  it("ships native purchases without the wallet or teleport screens and honors a later Stripe override", async () => {
    const { JSDOM } = await import("jsdom");
    vi.stubEnv("NODE_ENV", "production");
    const built = await buildSnapshot(project(), surface("purchase"), { platform: "ios" }).finally(
      () => vi.unstubAllEnvs(),
    );
    expect(stripeIsPresent(built.html)).toBe(false);
    expect(built.html).not.toContain("sw-teleport-style");
    expect(
      brotliCompressSync(built.html, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length,
    ).toBeLessThan(104_000);

    const dom = new JSDOM(built.html, { runScripts: "outside-only", url: "https://paywall.test/" });
    const { window } = dom;
    const events: { event_name: string }[] = [];
    const postMessage = (message: unknown) => {
      events.push(...JSON.parse(String(message)).payload.events);
    };
    window.webkit = { messageHandlers: { paywallMessageHandler: { postMessage } } };
    const checkoutUrl = "https://checkout.test/hosted";
    window.fetch = vi.fn(async () =>
      Response.json({
        checkoutContextId: "ctx",
        directive: { directive: "redirect", checkoutSessionId: "session", checkoutUrl },
      }),
    );
    const button = (id: string) => window.document.querySelector<HTMLButtonElement>(id);
    try {
      window.eval(window.document.querySelector('script[type="module"]')?.textContent ?? "");
      await vi.waitFor(() =>
        expect(events).toContainEqual(expect.objectContaining({ event_name: "ping" })),
      );
      const bridge: { accept(messages: object[]): void } = window.eval("window.paywall");
      bridge.accept([
        { event_name: "products", products: [{ product: "annual", productId: "annual_store" }] },
        {
          event_name: "template_variables",
          variables: {
            device: { platform: "ios", publicApiKey: "pk_test" },
            products: [{ annual: { price: "$37.49" } }],
          },
        },
      ]);
      await vi.waitFor(() => expect(button("#buy")?.textContent).toBe("$37.49"));
      button("#buy")?.click();
      expect(events).toContainEqual(
        expect.objectContaining({
          event_name: "purchase",
          product: "annual",
          product_identifier: "annual_store",
        }),
      );
      bridge.accept([{ event_name: "transaction_complete", product: "annual" }]);
      await vi.waitFor(() =>
        expect(window.document.querySelector("output")?.textContent).toBe("completed"),
      );
      expect(window.fetch).not.toHaveBeenCalled();

      bridge.accept([
        {
          event_name: "products",
          products: [{ product: "annual", productId: "live:price_override" }],
        },
      ]);
      button("#buy")?.click();
      await vi.waitFor(() =>
        expect(events).toContainEqual({ event_name: "open_url_external", url: checkoutUrl }),
      );
      expect(events.filter((event) => event.event_name === "purchase")).toHaveLength(1);
      button("#close")?.click();
      expect(events).toContainEqual({ event_name: "close" });
    } finally {
      window.close();
    }
  }, 120_000);

  it("keeps the teleport overlay and payment UI for a configured flow", async () => {
    const built = await buildSnapshot(project(), surface("teleport"), {});
    expect(built.html).toContain("sw-teleport-style");
    expect(built.html).toContain("checkout-sheet-wrapper");
  }, 120_000);

  it("keeps Stripe out of a paywall that never mentions checkout", async () => {
    const built = await buildSnapshot(project(), surface("tiny"), {});

    expect(stripeIsPresent(built.html)).toBe(false);
  }, 120_000);

  it("carries the sheet into a paywall configured for it", async () => {
    const built = await buildSnapshot(project(), surface("paid"), {});

    expect(built.html).toContain("js.stripe.com");
    expect(built.html).toContain("checkout-sheet-wrapper");
  }, 120_000);

  it("compiles the framework's checkout with the automatic JSX runtime", async () => {
    vi.mocked(viteBuild).mockClear();
    const built = await buildSnapshot(project(), surface("paid"), {});

    expect(vi.mocked(viteBuild).mock.calls[0]?.[0]?.esbuild).toEqual({
      jsx: "automatic",
      jsxImportSource: "react",
    });
    expect(built.html).not.toMatch(/\bReact\.createElement\b/);
  }, 120_000);

  it("carries it for applePay too, which falls back to the same sheet", async () => {
    const built = await buildSnapshot(project(), surface("wallet"), {});

    expect(built.html).toContain("js.stripe.com");
    expect(built.html).toContain("checkout-sheet-wrapper");
  }, 120_000);

  it("costs an external-checkout paywall nothing, since it only ever navigates", async () => {
    // `external` leaves for a hosted page, so the payment UI would be dead
    // weight. These three paywalls render identical markup and differ only in
    // the config key, so any difference in bytes is the payment UI itself.
    const plain = await buildSnapshot(project(), surface("basic"), {});
    const external = await buildSnapshot(project(), surface("hosted"), {});
    const sheet = await buildSnapshot(project(), surface("paid"), {});

    expect(stripeIsPresent(external.html)).toBe(false);
    // Not byte-identical: the config itself rides in the snapshot, so the
    // word "external" costs a few bytes. What must not appear is payment UI.
    expect(external.bytes - plain.bytes).toBeLessThan(200);
    expect(sheet.bytes - external.bytes).toBeGreaterThan(20_000);
  }, 120_000);
});

describe("per-platform product ids", () => {
  it("resolves each slot for the platform being built", async () => {
    const ios = await buildSnapshot(project(), surface("stores"), { platform: "ios" });
    const android = await buildSnapshot(project(), surface("stores"), { platform: "android" });

    expect(ios.products).toEqual({ monthly: "pro_999_month", annual: "pro_5999_year" });
    expect(android.products).toEqual({ monthly: "pro_999_month", annual: "pro_5999_year_play" });
    expect(ios.billingPlans).toEqual({ annual: "upFront" });
    expect(android.billingPlans).toEqual({});
  }, 120_000);

  it("refuses a platform a per-platform slot has no id for", async () => {
    await expect(buildSnapshot(project(), surface("stores"), { platform: "web" })).rejects.toThrow(
      /paywalls\/stores: `annual` has no product id for web/,
    );
  }, 120_000);

  it("falls back to the first id when no platform is given", async () => {
    const built = await buildSnapshot(project(), surface("stores"), {});
    expect(built.products.annual).toBe("pro_5999_year");
  }, 120_000);
});

describe("per-platform settings", () => {
  it("gives each platform build its own settings and document attributes", async () => {
    const [ios, android] = await Promise.all([
      buildSnapshot(project(), surface("stores"), { platform: "ios" }),
      buildSnapshot(project(), surface("stores"), { platform: "android" }),
    ]);

    expect(ios.settings.scroll_enabled).toBe(false);
    expect(android.settings.scroll_enabled).toBe(true);
    expect(ios.html).toContain('data-sw-scroll="false"');
    expect(android.html).toContain('data-sw-scroll="true"');
    expect(ios.settings.presentation_style).toEqual({ type: "FULLSCREEN" });
    expect(android.settings.presentation_style).toEqual({ type: "MODAL" });
    expect(android.html).toContain('data-sw-presentation="modal"');
  }, 240_000);

  it("uses each per-platform setting's default when no platform is given", async () => {
    const built = await buildSnapshot(project(), surface("stores"), {});
    expect(built.settings.scroll_enabled).toBe(true);
    expect(built.html).toContain('data-sw-scroll="true"');
  }, 120_000);

  it("hands the studio the settings of the platform it previews first", async () => {
    const payload = await buildStudioProject(
      FIXTURE,
      async (file) => (await import(String(file))).default,
    );
    const stores = payload.surfaces.find((one) => one.id === "stores");
    expect(stores?.platforms).toEqual(["ios", "android"]);
    expect(stores?.settings.scroll_enabled).toBe(false);
  });
});

describe("the trial reminder is written to the paywall's local notifications", () => {
  it("resolves the default-locale copy and times it from the catalogue's trial", async () => {
    const built = await buildSnapshot(project(), surface("demo"), {
      platform: "ios",
      catalogue: { demo_monthly: { trialPeriodDays: 7 } },
    });
    expect(built.settings.local_notifications).toEqual([
      {
        type: "TRIAL_STARTED",
        title: "Your trial ends soon",
        body: "Keep Pro.",
        delay: 5 * 86_400_000,
      },
    ]);
  }, 120_000);

  it("warns and writes none when no product has a trial", async () => {
    const built = await buildSnapshot(project(), surface("demo"), {
      platform: "ios",
      catalogue: { demo_monthly: {} },
    });
    expect(built.settings.local_notifications).toEqual([]);
    expect(built.warnings).toContain(
      "paywalls/demo: notifications.trialReminder is set but none of its products has a free trial in the dashboard, so no reminder is written server-side",
    );
  }, 120_000);

  it("leaves the field out of a build without a catalogue", async () => {
    const built = await buildSnapshot(project(), surface("demo"), {});
    expect(built.settings).not.toHaveProperty("local_notifications");
  }, 120_000);
});

describe("the snapshot's own config carries only its platform's ids", () => {
  const entryFor = (id: string, platform?: string) =>
    fs.readFileSync(
      path.join(
        FIXTURE,
        "superwall",
        ".superwall",
        "entries",
        "paywall",
        id,
        ...(platform === undefined ? [] : [platform]),
        "entry.jsx",
      ),
      "utf8",
    );

  it("bakes the resolved products into the entry for a platform build, each platform in its own directory", async () => {
    const android = await buildSnapshot(project(), surface("stores"), { platform: "android" });
    expect(entryFor("stores", "android")).toContain(
      'products: {"monthly":"pro_999_month","annual":"pro_5999_year_play"},',
    );
    expect(android.html).toContain("pro_5999_year_play");
    expect(android.htmlFile).toContain(path.join("dist", "paywall", "stores", "android"));

    const ios = await buildSnapshot(project(), surface("stores"), { platform: "ios" });
    expect(entryFor("stores", "ios")).toContain(
      'products: {"monthly":"pro_999_month","annual":"pro_5999_year"},',
    );
    expect(ios.snapshotId).not.toBe(android.snapshotId);
  }, 240_000);

  it("builds every platform concurrently without the builds trampling each other", async () => {
    const [ios, android, web] = await Promise.all([
      buildSnapshot(project(), surface("stores"), { platform: "ios" }),
      buildSnapshot(project(), surface("stores"), { platform: "android" }),
      buildSnapshot(project(), surface("stores"), { platform: "web" }).catch(
        (error: Error) => error,
      ),
    ]);

    expect(ios.html).toContain('annual:"pro_5999_year"');
    expect(ios.html).not.toContain("pro_5999_year_play");
    expect(android.html).toContain('annual:"pro_5999_year_play"');
    expect(android.html).not.toMatch(/pro_5999_year["']/);
    expect(ios.snapshotId).not.toBe(android.snapshotId);
    expect(web).toBeInstanceOf(Error);
  }, 240_000);

  it("leaves the config untouched when no platform is given, so dev resolves by device", async () => {
    await buildSnapshot(project(), surface("stores"), {});
    expect(entryFor("stores")).not.toContain("products: {");
  }, 120_000);
});

describe("a product only a custom store sells", () => {
  const build = (id: string, product: string, stores: string[]) =>
    buildSnapshot(project(), surface(id), {
      platform: "ios",
      catalogue: { [product]: { price: "$9.99", trialPeriodDays: 7 } },
      stores: { [product]: stores },
    });

  it("reaches the page under the id the SDK gives it, and push under its own", async () => {
    const built = await build("demo", "demo_monthly", ["custom"]);
    expect(built.html.match(/products:\{primary:"custom\|demo_monthly"\}/g)).toHaveLength(2);
    expect(built.html).not.toContain('"demo_monthly"');
    expect(built.html).toContain("$9.99");
    expect(built.products).toEqual({ primary: "demo_monthly" });
    expect(built.settings.local_notifications).toHaveLength(1);
  }, 120_000);

  it("is prefixed when its products come in through a spread", async () => {
    const built = await build("spread", "spread_year", ["custom"]);
    expect(built.html).toContain('annual:"custom|spread_year"');
    expect(built.products).toEqual({ annual: "spread_year" });
  }, 120_000);

  it("keeps its id when an app store sells it too", async () => {
    const built = await build("demo", "demo_monthly", ["app-store", "custom"]);
    expect(built.html).not.toContain("custom|demo_monthly");
    expect(built.html).toContain('primary:"demo_monthly"');
  }, 120_000);
});

describe("other platforms' product ids never reach the snapshot", () => {
  it("rewrites the config module itself, so the raw per-platform map is gone from the bundle", async () => {
    const android = await buildSnapshot(project(), surface("stores"), { platform: "android" });
    expect(android.html).toContain("pro_5999_year_play");
    expect(android.html).not.toMatch(/pro_5999_year["']/);

    const ios = await buildSnapshot(project(), surface("stores"), { platform: "ios" });
    expect(ios.html).toContain('"pro_5999_year"');
    expect(ios.html).not.toContain("pro_5999_year_play");
  }, 240_000);

  it("keeps the map in a dev build, where the mock resolves it by device", async () => {
    const dev = await buildSnapshot(project(), surface("stores"), {});
    expect(dev.html).toContain("pro_5999_year_play");
  }, 120_000);

  it("falls back to the entry-level resolution when products come in through a spread", async () => {
    const android = await buildSnapshot(project(), surface("spread"), { platform: "android" });
    expect(android.products).toEqual({ annual: "spread_year_play" });
    expect(android.html).toContain('annual:"spread_year_play"');
  }, 120_000);
});

describe("rewriteConfigProducts", () => {
  const parse = rollupParse;
  const resolved = { annual: "play" };

  it("replaces the products literal inside definePaywall(...) and inside a bare object", () => {
    const wrapped =
      'export default definePaywall({ name: "x", products: { annual: { ios: "a", android: "b" } }, checkout: "sheet" });';
    expect(rewriteConfigProducts(wrapped, parse(wrapped), resolved)).toBe(
      'export default definePaywall({ name: "x", products: {"annual":"play"}, checkout: "sheet" });',
    );
    const bare = 'export default { "products": ["ignored"] };';
    expect(rewriteConfigProducts(bare, parse(bare), resolved)).toBe(
      'export default {"annual":"play"};'.replace(
        '{"annual":"play"}',
        '{ "products": {"annual":"play"} }',
      ),
    );
  });

  it("leaves shapes it cannot see through alone", () => {
    for (const code of [
      "const c = { products: {} }; export default c;",
      "export default definePaywall({ ...shared });",
      "export default definePaywall(build());",
      "export const x = 1;",
    ]) {
      expect(rewriteConfigProducts(code, parse(code), resolved)).toBeUndefined();
    }
  });
});

describe("paywall settings ride on the snapshot", () => {
  it("resolves every setting from config.ts so push can stamp them", async () => {
    const built = await buildSnapshot(project(), surface("drawer"), {});
    expect(built.settings).toEqual({
      presentation_style: { type: "DRAWER", height: 60, corner_radius: 15 },
      feature_gating: "gated",
      on_device_cache: false,
      scroll_enabled: true,
      game_controller_enabled: true,
    });
  }, 120_000);

  it("a paywall that says nothing gets the editor defaults", async () => {
    const built = await buildSnapshot(project(), surface("tiny"), {});
    expect(built.settings).toEqual({
      presentation_style: { type: "FULLSCREEN" },
      feature_gating: "non_gated",
      on_device_cache: true,
      scroll_enabled: true,
      game_controller_enabled: false,
    });
  }, 120_000);
});

describe("superwall dev serves the settings push would stamp", () => {
  const devSurfaces = async () => {
    const payload = await buildStudioProject(
      FIXTURE,
      async (file) => (await import(String(file))).default,
    );
    return payload.surfaces;
  };

  it("hands the device the same settings block the snapshot carries", async () => {
    const built = await buildSnapshot(project(), surface("drawer"), {});
    const dev = (await devSurfaces()).find((one) => one.id === "drawer");
    expect(dev?.settings).toEqual(built.settings);
  }, 120_000);

  it("agrees with the studio on which locales a surface speaks", async () => {
    const built = await buildSnapshot(project(), surface("demo"), {});
    const dev = (await devSurfaces()).find((one) => one.id === "demo");

    expect(built.locales).toEqual(dev?.locales);
    expect(built.locales).toContain("en");
  }, 120_000);

  it("puts that block on the manifest surface the SDK reads", async () => {
    const surfaces = await devSurfaces();
    const manifest = attachSurfaceDetails(
      { surfaces: [{ kind: "paywall", id: "drawer", url: "/preview/paywall/drawer" }] },
      surfaceDetailsFrom(surfaces),
    );
    const drawer = surfaces.find((one) => one.id === "drawer");
    expect(manifest.surfaces[0]?.settings).toEqual(drawer?.settings);
    expect(manifest.surfaces[0]?.settings?.presentation_style).toEqual({
      type: "DRAWER",
      height: 60,
      corner_radius: 15,
    });
  });
});

describe("checkout and background ride the settings block", () => {
  it("a sheet paywall's settings carry PAYWALL_EMBEDDED", async () => {
    const built = await buildSnapshot(project(), surface("paid"), {});
    expect(built.settings.web_checkout_destination).toBe("PAYWALL_EMBEDDED");
    expect(built.checkout).toBe("sheet");
  }, 120_000);

  it("a native-only paywall's settings carry no destination", async () => {
    const built = await buildSnapshot(project(), surface("tiny"), {});
    expect(built.settings).not.toHaveProperty("web_checkout_destination");
  }, 120_000);
});

const run = async (html: string, url = "https://paywall.test/") => {
  const { JSDOM } = await import("jsdom");
  const module = /<script type="module">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
  const dom = new JSDOM(html.replace(/<script type="module">[\s\S]*?<\/script>/, ""), {
    runScripts: "dangerously",
    url,
  });
  dom.window.eval(module);
  await new Promise((resolve) => setTimeout(resolve, 200));
  return [...dom.window.document.querySelectorAll<HTMLElement>("[data-sw-route]")].map((layer) => [
    layer.dataset.swRoute,
    layer.dataset.swState,
    layer.dataset.swPhase ?? null,
  ]);
};

describe("the layout's entry export", () => {
  it("opens the built paywall on the stack it returns, with nothing animating", async () => {
    const built = await buildSnapshot(project(), surface("resume"), {});

    expect(await run(built.html)).toEqual([
      ["index", "behind", null],
      ["goal", "active", null],
    ]);
  }, 120_000);

  it("opens on index for a layout without one, and the build says nothing about it", async () => {
    const warn = vi.spyOn(console, "warn");
    const log = vi.spyOn(console, "log");
    const built = await buildSnapshot(project(), surface("demo"), {});
    const said = [...warn.mock.calls, ...log.mock.calls].flat().map(String).join("\n");
    warn.mockRestore();
    log.mockRestore();

    expect(said).not.toMatch(/\bentry\b/);
    expect((await run(built.html)).map(([name]) => name)).toEqual(["index"]);
  }, 120_000);

  it("gives way to a sw_nav stack in the URL", async () => {
    const built = await buildSnapshot(project(), surface("resume"), {});

    expect(await run(built.html, "https://paywall.test/?sw_nav=goal")).toEqual([
      ["goal", "active", null],
    ]);
  }, 120_000);
});

describe("oversized media", () => {
  const [photo] = PHOTOS as [string];

  it("hosts the optimized bytes and keeps the original as the asset's source", async () => {
    const built = await buildSnapshot(project(), surface("oversized"), { assetBaseUrl: BASE });
    const [asset] = built.assets;

    expect(built.assets).toHaveLength(1);
    expect(asset?.source).toBe(photo);
    expect(asset?.path).toContain(path.join(".superwall", "media"));
    expect(asset?.bytes).toBe(fs.statSync(asset?.path ?? "").size);
    expect(asset?.sha256).toBe(sha256(asset?.path ?? ""));
    expect(asset?.bytes).toBeLessThan(fs.statSync(photo).size * 0.9);
    expect(built.html).toContain(`${BASE}/${asset?.fileName}`);
    expect(built.optimized).toEqual([
      {
        source: photo,
        optimized: asset?.path,
        before: fs.statSync(photo).size,
        after: asset?.bytes,
      },
    ]);
    expect(built.warnings).toEqual([]);
  }, 120_000);

  it("hosts the original bytes untouched when optimization is turned off", async () => {
    const built = await buildSnapshot(project(), surface("oversized"), {
      assetBaseUrl: BASE,
      optimizeAssets: false,
    });
    const [asset] = built.assets;

    expect(built.assets).toHaveLength(1);
    expect(asset?.path).toBe(photo);
    expect(asset?.sha256).toBe(sha256(photo));
    expect(built.optimized).toEqual([]);
    expect(built.warnings).toEqual([]);
  }, 120_000);

  it("holds the original file to the assets/ rule, never the cached copy", async () => {
    const failure = await buildSnapshot(project(), surface("oversized-stray"), {
      assetBaseUrl: BASE,
    }).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    expect(failure).toContain("paywalls/oversized-stray/components/photo.jpg");
    expect(failure).not.toContain(".superwall");
  }, 120_000);

  it("inlines the optimized bytes when nothing is hosted", async () => {
    const built = await buildSnapshot(project(), surface("oversized"));

    expect(built.assets).toEqual([]);
    expect(built.optimized).toHaveLength(1);
    expect(built.bytes).toBeLessThan(fs.statSync(photo).size);
  }, 120_000);
});

const MISPLACED_ANNOTATION =
  /node_modules[\\/].*contains an annotation that Rollup cannot interpret/s;

const printedBy = async (build: () => Promise<unknown>): Promise<string> => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await build();
    return warn.mock.calls.flat().map(String).join("\n");
  } finally {
    warn.mockRestore();
  }
};

describe("Rollup warnings from dependencies", () => {
  it("would print a misplaced annotation from a dependency without the filter", async () => {
    const actual = await vi.importActual<typeof import("vite")>("vite");
    vi.mocked(viteBuild).mockImplementationOnce((config = {}) =>
      actual.build({
        ...config,
        build: {
          ...config.build,
          rollupOptions: { ...config.build?.rollupOptions, onwarn: undefined },
        },
      }),
    );

    expect(await printedBy(() => buildSnapshot(project(), surface("basic")))).toMatch(
      MISPLACED_ANNOTATION,
    );
  }, 120_000);

  it("prints none of them in a real build", async () => {
    expect(await printedBy(() => buildSnapshot(project(), surface("basic")))).not.toMatch(
      MISPLACED_ANNOTATION,
    );
  }, 120_000);
});

// The fixture is a synthetic two-glyph TrueType face (.notdef and a rectangle).
it("ships a single WOFF2 copy, retains CSS fallback and only warms the smaller file", async () => {
  const options = { assetBaseUrl: BASE };
  const buildFont = () => buildSnapshot(project(), surface("font"), options);
  const a = await buildFont();
  const original = byName(a.assets, "box.ttf");
  const [copy] = a.assets.filter((asset) => asset.mime === "font/woff2");
  expect(copy).toBeDefined();
  expect(a.assets).toHaveLength(2);
  expect(copy!.bytes).toBeLessThan(original.bytes);
  expect(sha256(copy!.path)).toBe(copy!.sha256);
  expect(fs.readFileSync(copy!.path).toString("ascii", 0, 4)).toBe("wOF2");
  expect(a.html).toContain(`${BASE}/${copy!.fileName}`);
  const css = a.html.match(/<style[^>]*>([^<]*?@font-face[^<]*)<\/style>/)?.[1] ?? "";
  expect(css.indexOf(copy!.fileName)).toBeGreaterThan(css.indexOf("local("));
  expect(css.indexOf(original.fileName)).toBeGreaterThan(css.indexOf(copy!.fileName));
  expect(css).toContain("https://example.com/remote.otf");
  expect(css).toContain("font-display:swap");
  expect(css).toContain("truetype");
  expect(a.html.match(/id="sw-route-assets">([^<]+)/)?.[1]).toBe(
    JSON.stringify({ index: [], "*": [{ url: `${BASE}/${copy!.fileName}`, as: "font" }] }),
  );
  expect((await buildFont()).html).toBe(a.html);
  const plain = await buildSnapshot(project(), surface("font"), {
    ...options,
    optimizeAssets: false,
  });
  expect(plain.assets).toHaveLength(1);
  expect(plain.html).not.toContain(copy!.fileName);
  expect(plain.html).toContain(original.fileName);
}, 60000);
