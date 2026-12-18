import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PaywallDefinition } from "../../src/config";
import {
  SAMPLE_DEFAULTS,
  buildStudioProject,
  buildStudioProjects,
  type ConfigLoader,
} from "../../src/preview/project";
import {
  createOriginSafeAreaReader,
  fetchDocument,
  parseOriginSafeArea,
} from "../../src/preview/origin";

/**
 * The production loader evaluates config.ts under the tsx runtime the CLI
 * always runs in; vitest has no TS-capable native import, so payload
 * assembly is tested through the injectable loader (JSON-shaped configs).
 * The default loader's failure branch is covered by the broken-config case.
 */
const jsonLoader: ConfigLoader = (file) =>
  Promise.resolve(JSON.parse(fs.readFileSync(file, "utf8")) as PaywallDefinition);

const roots: string[] = [];

const scaffold = (files: Record<string, string>): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-studio-data-"));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const targetPath = path.join(root, file);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, content);
  }
  return root;
};

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("buildStudioProject", () => {
  it("evaluates configs server-side into the studio payload", async () => {
    const root = scaffold({
      "superwall/messages/en.ts": "export default {}\n",
      "superwall/paywalls/plus-upgrade/app/layout.tsx": "export default () => null\n",
      "superwall/paywalls/plus-upgrade/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/plus-upgrade/app/offer.tsx": "export default () => null\n",
      "superwall/paywalls/plus-upgrade/messages/es.ts": "export default {}\n",
      "superwall/paywalls/plus-upgrade/config.ts": JSON.stringify({
        platforms: ["ios", "android"],
        variables: { plan: { type: "enum", values: ["go", "plus"], default: "plus" } },
        localization: { defaultLocale: "en", messages: { de: {} } },
      }),
      "superwall/superwall.lock": JSON.stringify({
        version: 1,
        apps: { ios: "7", android: "8" },
        paywalls: {
          "plus-upgrade": { ios: { paywallId: "208540" }, android: { paywallId: "208541" } },
        },
        funnels: {},
      }),
    });

    const payload = await buildStudioProject(root, jsonLoader);

    expect(payload.title).toBe(path.basename(root));
    expect(payload.surfaces).toHaveLength(1);
    const surface = payload.surfaces[0];
    expect(surface).toMatchObject({
      kind: "paywall",
      id: "plus-upgrade",
      routes: ["index", "offer"],
      platforms: ["ios", "android"],
      paywallId: "208540",
    });
    // Shared + local + config-declared locales, deduped and sorted.
    expect(surface.locales).toEqual(["de", "en", "es"]);
  });

  it("carries the paywall a surface was rebuilt from, when the lock records one", async () => {
    const root = scaffold({
      "superwall/paywalls/rebuilt/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/rebuilt/config.ts": JSON.stringify({}),
      "superwall/paywalls/fresh/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/fresh/config.ts": JSON.stringify({}),
      "superwall/superwall.lock": JSON.stringify({
        version: 1,
        apps: {},
        paywalls: {},
        funnels: {},
        origins: {
          "paywall/rebuilt": { paywallId: "65920", url: "https://runtime.example/doc/abc" },
          "paywall/broken": { paywallId: 1 },
          "paywall/fresh": 5,
        },
      }),
    });

    const payload = await buildStudioProject(root, jsonLoader);
    const surfaces = Object.fromEntries(payload.surfaces.map((surface) => [surface.id, surface]));
    expect(surfaces.rebuilt?.origin).toEqual({
      paywallId: "65920",
      url: "https://runtime.example/doc/abc",
    });
    expect(surfaces.fresh).not.toHaveProperty("origin");
  });

  it("carries the native screen a surface was rebuilt from, screenshot included", async () => {
    const root = scaffold({
      "superwall/paywalls/update-required/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/update-required/config.ts": JSON.stringify({}),
      "superwall/paywalls/rate-us/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/rate-us/config.ts": JSON.stringify({}),
      "superwall/superwall.lock": JSON.stringify({
        version: 1,
        apps: {},
        paywalls: {},
        funnels: {},
        origins: {
          "paywall/update-required": {
            path: "../App/UpdateRequiredView.swift",
            framework: "swiftui",
            screenshot: "original.png",
          },
          "paywall/rate-us": { path: "src/RateUs.tsx", framework: "react-native", screenshot: 1 },
          "paywall/odd": { path: "x.kt", framework: "kotlin" },
        },
      }),
    });

    const payload = await buildStudioProject(root, jsonLoader);
    const surfaces = Object.fromEntries(payload.surfaces.map((surface) => [surface.id, surface]));
    expect(surfaces["update-required"]?.origin).toEqual({
      path: "../App/UpdateRequiredView.swift",
      framework: "swiftui",
      screenshot: "original.png",
    });
    expect(surfaces["rate-us"]?.origin).toEqual({
      path: "src/RateUs.tsx",
      framework: "react-native",
    });
  });

  it("ignores an origins section with nothing usable in it", async () => {
    const root = scaffold({
      "superwall/paywalls/fresh/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/fresh/config.ts": JSON.stringify({}),
      "superwall/superwall.lock": JSON.stringify({
        version: 1,
        apps: {},
        paywalls: {},
        funnels: {},
        origins: { "paywall/fresh": { url: "https://runtime.example/doc/abc" } },
      }),
    });

    const payload = await buildStudioProject(root, jsonLoader);
    expect(payload.surfaces[0]).not.toHaveProperty("origin");
  });

  it("keeps a surface listed when its config.ts is broken", async () => {
    const root = scaffold({
      "superwall/paywalls/broken/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/broken/config.ts": "this is not typescript {{{\n",
    });

    const payload = await buildStudioProject(root);
    expect(payload.surfaces).toHaveLength(1);
    expect(payload.surfaces[0]).toMatchObject({ id: "broken", configFailed: true });
  });

  it("marks only the surfaces whose config.ts loaded nothing as failed", async () => {
    const root = scaffold({
      "superwall/paywalls/good/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/good/config.ts": JSON.stringify({ products: { monthly: "m" } }),
      "superwall/paywalls/empty/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/empty/config.ts": "",
    });
    const loader: ConfigLoader = (file) =>
      fs.readFileSync(file, "utf8") === "" ? Promise.resolve(undefined) : jsonLoader(file);

    const payload = await buildStudioProject(root, loader);
    const byId = Object.fromEntries(payload.surfaces.map((surface) => [surface.id, surface]));
    expect(byId.good?.configFailed).toBeUndefined();
    expect(byId.good?.products).toEqual({ monthly: "m" });
    expect(byId.empty?.configFailed).toBe(true);
  });
});

describe("buildStudioProject products", () => {
  it("maps each reference to its product id, falling back to the reference itself", async () => {
    const root = scaffold({
      "superwall/paywalls/pro/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/pro/config.ts": JSON.stringify({
        products: {
          primary: "pro_3999_year",
          secondary: { productId: "pro_999_month" },
          placeholder: {},
        },
      }),
    });

    const payload = await buildStudioProject(root, jsonLoader);

    expect(payload.surfaces[0]?.products).toEqual({
      primary: "pro_3999_year",
      secondary: "pro_999_month",
      placeholder: "placeholder",
    });
  });
});

describe("buildStudioProjects", () => {
  it("serves a single project as itself, listed once, with the sample defaults", async () => {
    const root = scaffold({
      "superwall/paywalls/pro/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/pro/config.ts": JSON.stringify({}),
    });

    const payload = await buildStudioProjects([{ slug: "app", root }], jsonLoader);

    expect(payload.title).toBe(path.basename(root));
    expect(payload.projects).toEqual([{ slug: "app", title: path.basename(root) }]);
    expect(payload.samples).toBe(SAMPLE_DEFAULTS);
    expect(payload.surfaces.map((surface) => surface.id)).toEqual(["pro"]);
    expect(payload.surfaces[0]).not.toHaveProperty("project");
  });

  it("merges several projects, tagging every surface with its project slug", async () => {
    const alpha = scaffold({
      "superwall/paywalls/pro/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/pro/config.ts": JSON.stringify({}),
      "superwall/paywalls/pro/app/helper.ts": "export const x = 1\n",
    });
    const beta = scaffold({
      "superwall/funnels/onboarding/app/index.tsx": "export default () => null\n",
      "superwall/funnels/onboarding/config.ts": JSON.stringify({}),
    });

    const payload = await buildStudioProjects(
      [
        { slug: "alpha", root: alpha },
        { slug: "beta", root: beta },
      ],
      jsonLoader,
    );

    expect(payload.title).toBe("2 projects");
    expect(payload.projects).toEqual([
      { slug: "alpha", title: path.basename(alpha) },
      { slug: "beta", title: path.basename(beta) },
    ]);
    expect(payload.samples).toBe(SAMPLE_DEFAULTS);
    expect(payload.surfaces.map((surface) => [surface.project, surface.kind, surface.id])).toEqual([
      ["alpha", "paywall", "pro"],
      ["beta", "funnel", "onboarding"],
    ]);
    expect(payload.diagnostics).toHaveLength(1);
    expect(payload.diagnostics[0]).toContain("helper.ts");
  });

  it("reports an empty studio when no project is served", async () => {
    const payload = await buildStudioProjects([], jsonLoader);
    expect(payload).toMatchObject({
      title: "0 projects",
      projects: [],
      surfaces: [],
      diagnostics: [],
    });
  });
});

describe("per-platform products in the studio payload", () => {
  it("resolves ids for the surface's first platform and lists every id for typing", async () => {
    const root = scaffold({
      "superwall/paywalls/stores/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/stores/config.ts": JSON.stringify({
        platforms: ["android", "ios"],
        products: {
          monthly: "pro_month",
          annual: { ios: "pro_year", android: "pro_year_play" },
          web: { web: "live:price_1:trial" },
        },
      }),
    });

    const payload = await buildStudioProject(root, jsonLoader);
    const surface = payload.surfaces[0];
    expect(surface?.products).toEqual({
      monthly: "pro_month",
      annual: "pro_year_play",
      web: "live:price_1:trial",
    });
    expect(surface?.productIds).toEqual({
      monthly: ["pro_month"],
      annual: ["pro_year", "pro_year_play"],
      web: ["live:price_1:trial"],
    });
  });

  it("uses the lock's first platform when the config names none", async () => {
    const root = scaffold({
      "superwall/paywalls/stores/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/stores/config.ts": JSON.stringify({
        products: { annual: { ios: "pro_year", android: "pro_year_play" } },
      }),
      "superwall/superwall.lock": JSON.stringify({
        version: 1,
        apps: { android: "8" },
        paywalls: {},
        funnels: {},
      }),
    });

    const payload = await buildStudioProject(root, jsonLoader);
    expect(payload.surfaces[0]?.products).toEqual({ annual: "pro_year_play" });
  });

  it("tells the studio the platforms the lock binds when the config names none", async () => {
    const root = scaffold({
      "superwall/paywalls/site/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/site/config.ts": JSON.stringify({ products: { annual: "pro_year" } }),
      "superwall/superwall.lock": JSON.stringify({
        version: 1,
        apps: { web: "52518" },
        paywalls: {},
        funnels: {},
      }),
    });

    const payload = await buildStudioProject(root, jsonLoader);
    expect(payload.surfaces[0]?.platforms).toEqual(["web"]);

    const unbound = scaffold({
      "superwall/paywalls/site/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/site/config.ts": JSON.stringify({ products: { annual: "pro_year" } }),
    });
    expect((await buildStudioProject(unbound, jsonLoader)).surfaces[0]?.platforms).toBeUndefined();
  });
});

const servedDocument = (paywall: Record<string, unknown> | undefined, style = "") =>
  `<html><head>${style}</head><body><script id="vike_pageContext" type="application/json">${JSON.stringify(
    {
      pageProps: {
        document: {
          schema: {},
          store: {
            "document:document": { typeName: "document" },
            ...(paywall === undefined
              ? {}
              : { "paywall:paywall": { typeName: "paywall", ...paywall } }),
          },
        },
      },
    },
  )}</script></body></html>`;

const BACKGROUND_STYLE =
  "<style>html { background-color: #0d0f12ff } html.dark { background-color: #000000ff }</style>";

describe("parseOriginSafeArea", () => {
  it("reads each editor Duo safe area mode with the page background", () => {
    for (const [served, mode] of [
      ["IGNORE", "ignore"],
      ["FILL", "fill"],
      ["BLACK", "black"],
      ["MANUAL", "manual"],
    ] as const) {
      expect(parseOriginSafeArea(servedDocument({ safeArea: served }, BACKGROUND_STYLE))).toEqual({
        status: "read",
        mode,
        background: { light: "#0d0f12", dark: "#000000" },
      });
    }
  });

  it("reads a paywall with no setting as read with no mode", () => {
    expect(
      parseOriginSafeArea(servedDocument({}, "<style>html { background-color: #ffffff }</style>")),
    ).toEqual({ status: "read", background: { light: "#ffffff" } });
    expect(parseOriginSafeArea(servedDocument({ safeArea: "SIDEWAYS" }))).toEqual({
      status: "read",
    });
  });

  it("calls a document it can't read unreadable, never no setting", () => {
    expect(parseOriginSafeArea("<html></html>")).toMatchObject({ status: "unreadable" });
    expect(
      parseOriginSafeArea('<script id="vike_pageContext" type="application/json">{nope</script>'),
    ).toMatchObject({ status: "unreadable" });
    expect(
      parseOriginSafeArea('<script id="vike_pageContext" type="application/json">{}</script>'),
    ).toMatchObject({ status: "unreadable" });
    expect(parseOriginSafeArea(servedDocument(undefined))).toMatchObject({
      status: "unreadable",
    });
  });
});

describe("createOriginSafeAreaReader", () => {
  it("fetches each URL once after a successful read", async () => {
    const fetched: string[] = [];
    const read = createOriginSafeAreaReader((url) => {
      fetched.push(url);
      return Promise.resolve(servedDocument({ safeArea: "FILL" }));
    });
    expect(await read("https://runtime.example/doc/a")).toEqual({ status: "read", mode: "fill" });
    expect(await read("https://runtime.example/doc/a")).toEqual({ status: "read", mode: "fill" });
    expect(fetched).toEqual(["https://runtime.example/doc/a"]);
  });

  it("reports a failed fetch as unreadable and tries again next time", async () => {
    let attempts = 0;
    const read = createOriginSafeAreaReader(() => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error("HTTP 503"))
        : Promise.resolve(servedDocument({ safeArea: "BLACK" }));
    });
    expect(await read("https://runtime.example/doc/b")).toEqual({
      status: "unreadable",
      reason: "couldn’t fetch https://runtime.example/doc/b: HTTP 503",
    });
    expect(await read("https://runtime.example/doc/b")).toEqual({ status: "read", mode: "black" });
  });

  it("names a rejection that isn't an Error", async () => {
    const read = createOriginSafeAreaReader(() => Promise.reject("offline"));
    expect(await read("https://runtime.example/doc/c")).toEqual({
      status: "unreadable",
      reason: "couldn’t fetch https://runtime.example/doc/c: offline",
    });
  });

  it("doesn't cache a document it couldn't parse", async () => {
    let attempts = 0;
    const read = createOriginSafeAreaReader(() => {
      attempts += 1;
      return Promise.resolve(attempts === 1 ? "<html></html>" : servedDocument({}));
    });
    expect(await read("https://runtime.example/doc/d")).toMatchObject({ status: "unreadable" });
    expect(await read("https://runtime.example/doc/d")).toEqual({ status: "read" });
  });
});

describe("fetchDocument", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("returns the body of a good response and throws on an error status", async () => {
    globalThis.fetch = ((url: string) =>
      Promise.resolve(
        url.endsWith("/ok")
          ? new Response("<html>ok</html>", { status: 200 })
          : new Response("gone", { status: 404 }),
      )) as typeof fetch;
    expect(await fetchDocument("https://runtime.example/ok")).toBe("<html>ok</html>");
    await expect(fetchDocument("https://runtime.example/missing")).rejects.toThrow("HTTP 404");
  });
});

describe("buildStudioProject origin safe area", () => {
  const scaffoldOrigins = () =>
    scaffold({
      "superwall/paywalls/filled/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/filled/config.ts": JSON.stringify({}),
      "superwall/paywalls/offline/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/offline/config.ts": JSON.stringify({}),
      "superwall/paywalls/native/app/index.tsx": "export default () => null\n",
      "superwall/paywalls/native/config.ts": JSON.stringify({}),
      "superwall/superwall.lock": JSON.stringify({
        version: 1,
        apps: {},
        paywalls: {},
        funnels: {},
        origins: {
          "paywall/filled": { paywallId: "290424", url: "https://runtime.example/doc/filled" },
          "paywall/offline": { paywallId: "290425", url: "https://runtime.example/doc/offline" },
          "paywall/native": { path: "App/Paywall.swift", framework: "swiftui" },
        },
      }),
    });

  it("attaches the served safe area to dashboard origins only", async () => {
    const root = scaffoldOrigins();
    const fetched: string[] = [];
    const readOriginSafeArea = createOriginSafeAreaReader((url) => {
      fetched.push(url);
      return url.endsWith("/filled")
        ? Promise.resolve(servedDocument({ safeArea: "FILL" }, BACKGROUND_STYLE))
        : Promise.reject(new Error("HTTP 500"));
    });

    const payload = await buildStudioProject(root, jsonLoader, { readOriginSafeArea });
    const surfaces = Object.fromEntries(payload.surfaces.map((surface) => [surface.id, surface]));

    expect(surfaces.filled?.origin).toEqual({
      paywallId: "290424",
      url: "https://runtime.example/doc/filled",
      safeArea: {
        status: "read",
        mode: "fill",
        background: { light: "#0d0f12", dark: "#000000" },
      },
    });
    expect(surfaces.offline?.origin).toEqual({
      paywallId: "290425",
      url: "https://runtime.example/doc/offline",
      safeArea: {
        status: "unreadable",
        reason: "couldn’t fetch https://runtime.example/doc/offline: HTTP 500",
      },
    });
    expect(surfaces.native?.origin).toEqual({ path: "App/Paywall.swift", framework: "swiftui" });
    expect(fetched.toSorted()).toEqual([
      "https://runtime.example/doc/filled",
      "https://runtime.example/doc/offline",
    ]);
  });

  it("passes the reader through buildStudioProjects", async () => {
    const root = scaffoldOrigins();
    const readOriginSafeArea = createOriginSafeAreaReader(() =>
      Promise.resolve(servedDocument({ safeArea: "BLACK" })),
    );
    const payload = await buildStudioProjects([{ slug: "one", root }], jsonLoader, {
      readOriginSafeArea,
    });
    const filled = payload.surfaces.find((surface) => surface.id === "filled");
    expect(filled?.origin).toMatchObject({ safeArea: { status: "read", mode: "black" } });
  });

  it("leaves origins untouched without a reader", async () => {
    const payload = await buildStudioProject(scaffoldOrigins(), jsonLoader);
    const filled = payload.surfaces.find((surface) => surface.id === "filled");
    expect(filled?.origin).toEqual({
      paywallId: "290424",
      url: "https://runtime.example/doc/filled",
    });
  });
});
