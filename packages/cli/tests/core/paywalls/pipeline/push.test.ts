import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { runPushPipeline, type PushContext } from "@/core/paywalls/pipeline/push";
import { createSuperwallApi } from "@/core/api/client";
import type { SuperwallApi } from "@/core/api/client";
import type {
  Framework,
  FrameworkProject,
  FrameworkSurface,
} from "@/core/paywalls/project/framework";
import { readLock, writeApp, writeBinding, writeLock } from "@/core/paywalls/project/lock";
import { runPull } from "@/core/paywalls/pull";
import { writeFakeFrameworkProject } from "../../../helpers/framework";
import { ui, useRenderer } from "@/ui";
import { selectRenderer } from "@/ui/select";
import { recordingRenderer, type RendererCall } from "../../../helpers/renderer";

selectRenderer({ mode: "json" });

const dirs: string[] = [];
const servers: http.Server[] = [];

const surfaceOf = (id: string, kind: "paywall" | "funnel" = "paywall"): FrameworkSurface => ({
  kind,
  id,
  dir: `/tmp/${id}`,
  configFile: `/tmp/${id}/config.ts`,
  routes: [],
});

function scaffold(ids: string[] = ["plus-upgrade"]): FrameworkProject {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-pipeline-"));
  dirs.push(dir);
  writeApp(dir, "ios", "42");
  for (const id of ids) {
    writeBinding(dir, "paywall", id, "ios", { paywallId: `208${ids.indexOf(id)}` });
  }
  return {
    root: dir,
    superwallDir: dir,
    marker: "package.json",
    packageName: "acme-paywalls",
    surfaces: ids.map((id) => surfaceOf(id)),
    diagnostics: [],
  };
}

interface Route {
  status?: number;
  body?: unknown;
}

interface Fake {
  calls: string[];
  paths: string[];
  bodies: Record<string, string>;
  routes: Record<string, Route>;
  api: SuperwallApi;
  bare: string;
}

async function fakeApi(routes: Record<string, Route> = {}): Promise<Fake> {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-pipeline-bare-"));
  dirs.push(bare);
  execFileSync("git", ["init", "--bare", "--initial-branch", "main", bare]);
  const fake: Fake = { calls: [], paths: [], bodies: {}, routes, api: createSuperwallApi({} as never), bare };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += String(chunk)));
    req.on("end", () => {
      const url = req.url ?? "";
      const kind = url.startsWith("/v2/projects")
        ? "projects"
        : url.startsWith("/v2/products")
          ? "products"
          : url.startsWith("/v2/campaigns?")
            ? "campaignList"
            : url.startsWith("/v2/paywalls?")
            ? "paywalls"
            : url === "/v2/paywalls" && req.method === "POST"
              ? "create"
              : url.endsWith("/assets")
                ? "assets"
                : url.endsWith("/promote")
                  ? "promote"
                  : url.endsWith("/source-access")
                    ? "access"
                    : url.endsWith("/source-commit")
                      ? "link"
                      : url.endsWith("/versions") && req.method === "GET"
                        ? "history"
                        : url.endsWith("/versions")
                          ? "versions"
                        : /^\/v2\/paywalls\/[^/]+$/.test(url) && req.method === "GET"
                          ? "live"
                          : /^\/v2\/paywalls\/[^/]+$/.test(url) && req.method === "PATCH"
                            ? "rename"
                            : "other";
      fake.calls.push(kind);
      fake.paths.push(url);
      fake.bodies[kind] = raw;

      const route = fake.routes[kind] ?? {};
      const fallback: Record<string, unknown> = {
        assets: { assets: [] },
        versions: { version: 7, snapshot_id: "abc", url: "u" },
        access: {
          repo: "org1-app42",
          remote: `file://${bare}`,
          branch: "main",
          token: "art_v1_deadbeefcafebabe?expires=1790000000",
          token_id: "tok_1",
        },
        link: { commit_sha: "linked" },
        promote: { version: 7, url: "u" },
        live: { id: "2080" },
        rename: { id: "2080" },
        history: { object: "list", data: [] },
        paywalls: { data: [] },
        campaignList: { data: [] },
        create: { id: 9 },
        projects: { data: [{ id: "9", applications: [{ id: "42" }] }] },
        products: {
          data: [
            { identifier: "pro_999_month", price: { amount: 999, currency: "USD" } },
            { identifier: "pro_5999_year", price: { amount: 5999, currency: "USD" } },
          ],
        },
        other: {},
      };
      const body = route.body ?? fallback[kind];
      const named =
        kind === "live" && (route.status ?? 200) < 300 && typeof body === "object" && body !== null
          ? { name: "Pro", ...body }
          : body;
      res.writeHead(route.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(named));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  process.env.SUPERWALL_API_KEY = "sk_test_pipeline";
  process.env.SUPERWALL_API_HOST = `http://127.0.0.1:${port}`;
  fake.api = createSuperwallApi({
    authMethod: "api_key",
    apiKey: "sk_test_pipeline",
    host: `http://127.0.0.1:${port}`,
    createdAt: new Date().toISOString(),
  });
  return fake;
}

const built = (over: Record<string, unknown> = {}) => ({
  name: "Pro",
  snapshotId: "abcdef0123456789",
  html: "<html></html>",
  bytes: 13,
  htmlFile: "x",
  assets: [],
  assetBytes: 0,
  ...over,
});

function frameworkFor(
  project: FrameworkProject,
  over: Partial<Framework> = {},
  steps: string[] = [],
): Framework {
  return {
    discoverProject: () => project,
    buildSnapshot: async () => {
      steps.push("build");
      return built();
    },
    startPreviewServer: async () => ({}),
    ...over,
  };
}

function contextFor(api: SuperwallApi): PushContext {
  return { api, outputMode: "json", interactive: false };
}

afterEach(async () => {
  delete process.env.SUPERWALL_API_KEY;
  delete process.env.SUPERWALL_API_HOST;
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("push runs link, build, assets, push and source, and stops before promote", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project),
  });

  assert.deepEqual(fake.calls, ["projects", "products", "live", "versions", "access", "link"]);
});

test("push sends the project's installed superwall version with the version", async () => {
  const project = scaffold();
  const installed = path.join(project.root, "node_modules", "superwall");
  fs.mkdirSync(installed, { recursive: true });
  fs.writeFileSync(path.join(installed, "package.json"), JSON.stringify({ name: "superwall", version: "2.6.0-beta.2" }));
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    dir: project.root,
    promote: false,
    load: async () => frameworkFor(project),
  });

  const body: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  assert.equal(Reflect.get(Object(body), "framework_version"), "2.6.0-beta.2");
});

test("a product Superwall has no record of stops the push before any version exists", async () => {
  const project = scaffold();
  const fake = await fakeApi({ products: { body: { data: [] } } });

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: true,
      load: async () =>
        frameworkFor(project, {
          buildSnapshot: async () => built({ products: { annual: "pro_5999_year" } }),
        }),
    }),
    /plus-upgrade: annual → pro_5999_year/,
  );

  // a published version is immutable, so nothing may reach Superwall
  assert.deepEqual(fake.calls, ["projects", "products"]);
});

test("an unreachable catalogue is not treated as an empty one", async () => {
  const project = scaffold();
  const fake = await fakeApi({ projects: { status: 500, body: {} } });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async () => built({ products: { annual: "pro_5999_year" } }),
      }),
  });

  assert.ok(fake.calls.includes("versions"), "the push proceeds rather than blaming products");
});

test("publish promotes only after the source push lands", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: true,
    load: async () => frameworkFor(project),
  });

  assert.deepEqual(fake.calls, [
    "projects",
    "products",
    "live",
    "versions",
    "access",
    "link",
    "promote",
  ]);
});

test("a paywall with assets syncs them before the version push", async () => {
  const project = scaffold();
  const asset = path.join(project.superwallDir, "hero.png");
  fs.writeFileSync(asset, Buffer.alloc(64, 1));
  const fake = await fakeApi({
    assets: {
      body: {
        assets: [
          {
            sha256: "aaa",
            url: "https://user-content.superwalleditor.com/user-content/hl/42/aaa.png",
          },
        ],
      },
    },
  });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async () =>
          built({
            assets: [
              { fileName: "aaa.png", sha256: "aaa", bytes: 64, mime: "image/png", path: asset },
            ],
            assetBytes: 64,
          }),
      }),
  });

  assert.deepEqual(fake.calls, [
    "projects",
    "products",
    "live",
    "assets",
    "versions",
    "access",
    "link",
  ]);
  const version: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  assert.deepEqual(Reflect.get(Object(version), "assets"), [
    {
      url: "https://user-content.superwalleditor.com/user-content/hl/42/aaa.png",
      mime_type: "image/png",
    },
  ]);
});

test("a build failure stops the surface before anything is written to Superwall", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: true,
      load: async () =>
        frameworkFor(project, {
          buildSnapshot: async () => {
            throw new Error("vite exploded");
          },
        }),
    }),
    /vite exploded/,
  );
  assert.deepEqual(fake.calls, ["projects", "products"], "only the catalogue the build needs is read");
});

test("a framework too old to report assets fails before the version push", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () =>
        frameworkFor(project, {
          buildSnapshot: async () => {
            const stale = built();
            delete (stale as Record<string, unknown>).assets;
            return stale;
          },
        }),
    }),
    /update the project's superwall dependency/,
  );
  assert.deepEqual(fake.calls, ["projects", "products"]);
});

test("a link failure never builds — an unbindable surface has nothing to push to", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-pipeline-"));
  dirs.push(dir);
  const project: FrameworkProject = {
    root: dir,
    superwallDir: dir,
    surfaces: [surfaceOf("plus-upgrade")],
    diagnostics: [],
  };
  const fake = await fakeApi({ other: { status: 500, body: { error: "nope" } } });
  const steps: string[] = [];

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () => frameworkFor(project, {}, steps),
    }),
  );
  assert.deepEqual(steps, []);
});

for (const [label, status] of [
  ["4xx", 422],
  ["5xx", 503],
] as const) {
  test(`an assets ${label} fails the surface and never pushes a version`, async () => {
    const project = scaffold();
    const asset = path.join(project.superwallDir, "hero.png");
    fs.writeFileSync(asset, Buffer.alloc(64, 1));
    const fake = await fakeApi({ assets: { status, body: { error: "no" } } });

    await assert.rejects(
      runPushPipeline(contextFor(fake.api), {
        promote: true,
        load: async () =>
          frameworkFor(project, {
            buildSnapshot: async () =>
              built({
                assets: [
                  { fileName: "aaa.png", sha256: "aaa", bytes: 64, mime: "image/png", path: asset },
                ],
                assetBytes: 64,
              }),
          }),
      }),
      new RegExp(String(status)),
    );
    assert.deepEqual(fake.calls, ["projects", "products", "live", "assets"]);
  });
}

test("a version push failure never reaches source or promote", async () => {
  const project = scaffold();
  const fake = await fakeApi({ versions: { status: 500, body: { error: "boom" } } });

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: true,
      load: async () => frameworkFor(project),
    }),
    /500/,
  );
  assert.deepEqual(fake.calls, ["projects", "products", "live", "versions"]);
});

test("a failed live-version lookup never fails the push — the version is what matters", async () => {
  const project = scaffold();
  const fake = await fakeApi({ live: { status: 500, body: { message: "down" } } });

  await runPushPipeline(contextFor(fake.api), {
    promote: true,
    load: async () => frameworkFor(project),
  });

  assert.deepEqual(fake.calls, [
    "projects",
    "products",
    "live",
    "versions",
    "access",
    "link",
    "promote",
    "rename",
  ]);
  assert.deepEqual(JSON.parse(fake.bodies.rename ?? "{}"), { name: "Pro" });
});

test("a source failure blocks promote — production keeps the old version", async () => {
  const project = scaffold();
  const fake = await fakeApi({ link: { status: 500, body: { error: "rejected" } } });

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: true,
      load: async () => frameworkFor(project),
    }),
    /500/,
  );
  assert.deepEqual(fake.calls, ["projects", "products", "live", "versions", "access", "link", "link"]);
  assert.ok(!fake.calls.includes("promote"));
});

test("a source repo that cannot be reached fails the surface before promote", async () => {
  const project = scaffold();
  const fake = await fakeApi({ access: { status: 503, body: { error: "no repos" } } });

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: true,
      load: async () => frameworkFor(project),
    }),
    /503/,
  );
  assert.deepEqual(fake.calls, ["projects", "products", "live", "versions", "access"]);
});

test("a promote failure surfaces after the version is already safely pushed", async () => {
  const project = scaffold();
  const fake = await fakeApi({ promote: { status: 500, body: { error: "later" } } });

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: true,
      load: async () => frameworkFor(project),
    }),
    /500/,
  );
  assert.deepEqual(fake.calls, [
    "projects",
    "products",
    "live",
    "versions",
    "access",
    "link",
    "promote",
  ]);
});

test("a tree far past the old JSON cap publishes fine over git", async () => {
  const project = scaffold();
  fs.writeFileSync(path.join(project.superwallDir, "stray.bin"), Buffer.alloc(9 * 1024 * 1024, 4));
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: true,
    load: async () => frameworkFor(project),
  });

  assert.deepEqual(fake.calls, [
    "projects",
    "products",
    "live",
    "versions",
    "access",
    "link",
    "promote",
  ]);
  const tracked = execFileSync(
    "git",
    ["--git-dir", fake.bare, "ls-tree", "-r", "--name-only", "main"],
    { encoding: "utf8" },
  );
  assert.match(tracked, /stray\.bin/);
});

test("every surface builds up front, but the first failure stops shipping", async () => {
  const project = scaffold(["alpha", "beta"]);
  const fake = await fakeApi({ versions: { status: 500, body: {} } });
  const steps: string[] = [];

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () => frameworkFor(project, {}, steps),
    }),
  );
  assert.deepEqual(steps, ["build", "build"]);
  assert.deepEqual(
    fake.calls.filter((call) => !["live", "projects", "products"].includes(call)),
    ["versions"],
  );
});

test("--only narrows the run to one surface", async () => {
  const project = scaffold(["alpha", "beta"]);
  const fake = await fakeApi();
  const steps: string[] = [];

  await runPushPipeline(contextFor(fake.api), {
    ids: ["beta"],
    promote: false,
    load: async () => frameworkFor(project, {}, steps),
  });

  assert.deepEqual(steps, ["build"]);
  assert.deepEqual(fake.calls, ["projects", "products", "live", "versions", "access", "link"]);
});

test("the source bundle is collected once and reused for every surface", async () => {
  const project = scaffold(["alpha", "beta"]);
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project),
  });

  assert.deepEqual(fake.calls, [
    "projects",
    "products",
    "live",
    "live",
    "versions",
    "access",
    "link",
    "versions",
    "access",
    "link",
  ]);
});

test("an interactive run offers the app picker; a lock hit still never needs it", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await runPushPipeline(
    { ...contextFor(fake.api), interactive: true },
    {
      promote: false,
      load: async () => frameworkFor(project),
    },
  );

  assert.deepEqual(fake.calls, ["projects", "products", "live", "versions", "access", "link"]);
});

test("rich output renders through the spinner on success and on failure", async () => {
  const project = scaffold();
  const ok = await fakeApi();

  await runPushPipeline(
    { ...contextFor(ok.api), outputMode: "rich" },
    {
      promote: false,
      load: async () => frameworkFor(project),
    },
  );
  assert.deepEqual(ok.calls, ["projects", "products", "live", "versions", "access", "link"]);

  const failing = scaffold();
  const bad = await fakeApi({ versions: { status: 500, body: {} } });
  await assert.rejects(
    runPushPipeline(
      { ...contextFor(bad.api), outputMode: "rich" },
      {
        promote: false,
        load: async () => frameworkFor(failing),
      },
    ),
    /500/,
  );
});

test("a megabyte-scale asset is reported in MB, and one asset reads as singular", async () => {
  const project = scaffold();
  const asset = path.join(project.superwallDir, "big.png");
  fs.writeFileSync(asset, Buffer.alloc(2 * 1024 * 1024, 1));
  const fake = await fakeApi({
    assets: {
      body: {
        assets: [
          {
            sha256: "big",
            url: "https://user-content.superwalleditor.com/user-content/hl/42/big.png",
            upload_url: "http://127.0.0.1:1/nope",
          },
        ],
      },
    },
  });

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () =>
        frameworkFor(project, {
          buildSnapshot: async () =>
            built({
              assets: [
                {
                  fileName: "big.png",
                  sha256: "big",
                  bytes: 2 * 1024 * 1024,
                  mime: "image/png",
                  path: asset,
                },
              ],
              assetBytes: 2 * 1024 * 1024,
            }),
        }),
    }),
    /Couldn't upload big\.png/,
  );
  assert.deepEqual(fake.calls, ["projects", "products", "live", "assets"]);
});

test("-m threads the publish note into the source push verbatim", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  const note = "Ship the Q3 pricing test\n\nRolls the toggle default to plus.";

  await runPushPipeline(contextFor(fake.api), {
    message: note,
    promote: true,
    load: async () => frameworkFor(project),
  });

  const shown = execFileSync("git", ["--git-dir", fake.bare, "show", "main"], {
    encoding: "utf8",
  });
  assert.match(shown, /Ship the Q3 pricing test/);
  assert.match(shown, /Rolls the toggle default to plus\./);
});

test("without -m the payload carries no note field at all", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project),
  });

  const shown = execFileSync("git", ["--git-dir", fake.bare, "show", "main"], {
    encoding: "utf8",
  });
  assert.match(shown, /publish paywall\/plus-upgrade v7/);
});

test("an empty -m adds no body to the commit", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    message: "",
    promote: false,
    load: async () => frameworkFor(project),
  });

  const shown = execFileSync("git", ["--git-dir", fake.bare, "show", "main"], {
    encoding: "utf8",
  });
  assert.match(shown, /publish paywall\/plus-upgrade v7/);
});

test("an over-long note fails the run upfront, before anything is pushed", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  const steps: string[] = [];

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      message: "x".repeat(2001),
      promote: true,
      load: async () => frameworkFor(project, {}, steps),
    }),
    /Publish note is 2001 characters \(limit 2000\)\./,
  );
  assert.deepEqual(steps, []);
  assert.deepEqual(fake.calls, []);
});

test("a note exactly at the limit is accepted", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  const note = "x".repeat(2000);

  await runPushPipeline(contextFor(fake.api), {
    message: note,
    promote: false,
    load: async () => frameworkFor(project),
  });

  const shown = execFileSync("git", ["--git-dir", fake.bare, "show", "main"], {
    encoding: "utf8",
  });
  assert.ok(shown.includes(note));
});

test("an unresolved rename stops the push before anything is created or uploaded", async () => {
  const project = scaffold(["plus-upgrade"]);
  const renamed = surfaceOf("pro-upgrade");
  project.surfaces = [renamed];
  const fake = await fakeApi();

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () => frameworkFor(project),
    }),
    (error: Error) => /Cannot tell whether these are new or renamed/.test(error.message),
  );

  assert.deepEqual(fake.calls, [], "no version, no source push, and above all no create");
  assert.deepEqual(readLock(project.superwallDir).paywalls, {
    "plus-upgrade": { ios: { paywallId: "2080" } },
  });
});

test("a declared rename carries the live paywall id through the whole push", async () => {
  const project = scaffold(["plus-upgrade"]);
  const renamed = surfaceOf("pro-upgrade");
  project.surfaces = [renamed];
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    renames: ["plus-upgrade=pro-upgrade"],
    promote: false,
    load: async () => frameworkFor(project),
  });

  assert.deepEqual(readLock(project.superwallDir).paywalls, {
    "pro-upgrade": { ios: { paywallId: "2080", snapshot: "abcdef0123456789" } },
  });
  assert.ok(fake.calls.includes("versions"), "the renamed surface still pushes a version");
});

test("a surface whose snapshot already matches production is skipped entirely", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    live: {
      body: {
        id: "2080",
        version: 7,
        paywall_url: `https://r/x/headless/2080/${"a".repeat(64)}.html`,
      },
    },
  });

  await runPushPipeline(contextFor(fake.api), {
    promote: true,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async () => built({ snapshotId: "a".repeat(64) }),
      }),
  });

  assert.deepEqual(fake.calls, ["projects", "products", "live", "history"]);
});

const elite = { primary: "elite1w", stripePrimary: "stripe_elite1w" };

const eliteCatalogue = {
  body: {
    data: [
      { identifier: "elite1w", platform: "ios", store: "app_store" },
      { identifier: "stripe_elite1w", platform: "custom", store: "custom" },
    ],
  },
};

const pushedWith = (snapshot: string, stripeStore: string) => ({
  body: {
    object: "list",
    data: [
      {
        version: 6,
        snapshot_id: "0".repeat(64),
        products: [{ reference_name: "stripePrimary", identifier: "stripe_elite1w", store: "custom" }],
      },
      {
        version: 7,
        snapshot_id: snapshot,
        products: [
          { reference_name: "primary", identifier: "elite1w", store: "app-store" },
          { reference_name: "stripePrimary", identifier: "stripe_elite1w", store: stripeStore },
        ],
      },
    ],
  },
});

const liveOn = (snapshot: string) => ({
  body: { id: "2080", version: 7, paywall_url: `https://r/x/headless/2080/${snapshot}.html` },
});

test("a snapshot already pushed is pushed again when its version carries the wrong store", async () => {
  const project = scaffold();
  const snapshot = "a".repeat(64);
  writeBinding(project.superwallDir, "paywall", "plus-upgrade", "ios", {
    paywallId: "2080",
    snapshot,
  });
  const fake = await fakeApi({
    products: eliteCatalogue,
    live: liveOn(snapshot),
    history: pushedWith(snapshot, "app-store"),
  });

  await runPushPipeline(contextFor(fake.api), {
    promote: true,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async () => built({ snapshotId: snapshot, products: elite }),
      }),
  });

  assert.ok(fake.calls.includes("versions"), "the version is pushed again");
  assert.ok(fake.calls.includes("promote"), "and promoted, so the corrected stores go live");
  const body: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  assert.deepEqual(Reflect.get(Object(body), "products"), [
    { store: "app-store", identifier: "elite1w", reference_name: "primary" },
    { store: "custom", identifier: "stripe_elite1w", reference_name: "stripePrimary" },
  ]);
});

test("a corrected draft is not pushed again while production still has the old stores", async () => {
  const project = scaffold();
  const snapshot = "a".repeat(64);
  writeBinding(project.superwallDir, "paywall", "plus-upgrade", "ios", {
    paywallId: "2080",
    snapshot,
  });
  const fake = await fakeApi({
    products: eliteCatalogue,
    live: liveOn("b".repeat(64)),
    history: pushedWith(snapshot, "custom"),
  });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async () => built({ snapshotId: snapshot, products: elite }),
      }),
  });

  assert.deepEqual(fake.calls, ["projects", "products", "live", "history"]);
});

test("a version whose source failed is pushed again first when its stores were wrong", async () => {
  const project = scaffold();
  const snapshot = "a".repeat(64);
  writeBinding(project.superwallDir, "paywall", "plus-upgrade", "ios", {
    paywallId: "2080",
    snapshot,
    sourcePending: 7,
  });
  const fake = await fakeApi({
    products: eliteCatalogue,
    live: liveOn("b".repeat(64)),
    history: pushedWith(snapshot, "app-store"),
  });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async () => built({ snapshotId: snapshot, products: elite }),
      }),
  });

  assert.deepEqual(fake.calls, ["projects", "products", "live", "history", "versions", "access", "link"]);
  assert.equal(readLock(project.superwallDir).paywalls["plus-upgrade"]?.ios?.sourcePending, undefined);
});

test("a changed snapshot still ships when production is on an older one", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    live: {
      body: {
        id: "2080",
        version: 7,
        paywall_url: `https://r/x/headless/2080/${"b".repeat(64)}.html`,
      },
    },
  });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async () => built({ snapshotId: "a".repeat(64) }),
      }),
  });

  assert.deepEqual(fake.calls, ["projects", "products", "live", "versions", "access", "link"]);
});

test("--id selects several surfaces, and an unknown id names what the project has", async () => {
  const project = scaffold(["alpha", "beta", "gamma"]);
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    ids: ["alpha", "gamma"],
    promote: false,
    load: async () => frameworkFor(project),
  });
  assert.equal(fake.calls.filter((call) => call === "versions").length, 2);

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      ids: ["nope"],
      promote: false,
      load: async () => frameworkFor(project),
    }),
    /No paywall or funnel named "nope".*alpha, beta, gamma/s,
  );
});

test("--id accepts a comma-separated list", async () => {
  const project = scaffold(["alpha", "beta", "gamma"]);
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    ids: ["alpha,beta"],
    promote: false,
    load: async () => frameworkFor(project),
  });

  assert.equal(fake.calls.filter((call) => call === "versions").length, 2);
});

test("pushing twice with no edits skips the second run — the version already exists", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    live: {
      body: {
        id: "2080",
        version: 11,
        paywall_url: `https://r/x/headless/2080/${"c".repeat(64)}.html`,
      },
    },
  });
  const load = async () => frameworkFor(project);

  await runPushPipeline(contextFor(fake.api), { promote: false, load });
  assert.deepEqual(fake.calls, ["projects", "products", "live", "versions", "access", "link"]);

  fake.calls.length = 0;
  await runPushPipeline(contextFor(fake.api), { promote: false, load });
  assert.deepEqual(
    fake.calls,
    ["projects", "products", "live", "history"],
    "nothing to push: the built snapshot is already a version",
  );
});

test("publish refuses to re-push an identical version and points at promote instead", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    live: {
      body: {
        id: "2080",
        version: 11,
        paywall_url: `https://r/x/headless/2080/${"c".repeat(64)}.html`,
      },
    },
  });
  const load = async () => frameworkFor(project);

  await runPushPipeline(contextFor(fake.api), { promote: false, load });
  fake.calls.length = 0;

  await runPushPipeline(contextFor(fake.api), { promote: true, load });

  assert.deepEqual(
    fake.calls,
    ["projects", "products", "live", "history"],
    "no second version push, and no promote of an old push",
  );
});

test("publish still pushes and promotes when the code actually changed", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  let snapshot = "a".repeat(64);

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      frameworkFor(project, { buildSnapshot: async () => built({ snapshotId: snapshot }) }),
  });
  fake.calls.length = 0;

  snapshot = "d".repeat(64);
  await runPushPipeline(contextFor(fake.api), {
    promote: true,
    load: async () =>
      frameworkFor(project, { buildSnapshot: async () => built({ snapshotId: snapshot }) }),
  });

  assert.deepEqual(fake.calls, [
    "projects",
    "products",
    "live",
    "versions",
    "access",
    "link",
    "promote",
  ]);
});

test("push stays quiet about a pending promote — that hint belongs to publish", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    live: {
      body: {
        id: "2080",
        version: 11,
        paywall_url: `https://r/x/headless/2080/${"c".repeat(64)}.html`,
      },
    },
  });
  const load = async () => frameworkFor(project);
  const warnings: string[] = [];
  const warn = ui.warn;
  ui.warn = (message: string) => warnings.push(message);

  try {
    await runPushPipeline(contextFor(fake.api), { promote: false, load });
    warnings.length = 0;
    await runPushPipeline(contextFor(fake.api), { promote: false, load });
    assert.deepEqual(warnings, [], "push says nothing about promoting");

    await runPushPipeline(contextFor(fake.api), { promote: true, load });
    assert.equal(warnings.length, 1, "publish does");
    assert.match(warnings[0] ?? "", /is pushed but not live/);
  } finally {
    ui.warn = warn;
  }
});

test("no promote hint when the built snapshot is what production already serves", async () => {
  const project = scaffold();
  const snapshot = "e".repeat(64);
  const fake = await fakeApi({
    live: {
      body: { id: "2080", version: 7, paywall_url: `https://r/x/headless/2080/${snapshot}.html` },
    },
  });
  const warnings: string[] = [];
  const warn = ui.warn;
  ui.warn = (message: string) => warnings.push(message);

  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: true,
      load: async () =>
        frameworkFor(project, { buildSnapshot: async () => built({ snapshotId: snapshot }) }),
    });
    assert.deepEqual(
      fake.calls,
      ["projects", "products", "live", "history"],
      "already live: nothing to push, nothing to promote",
    );
    assert.deepEqual(warnings, [], "and nothing to warn about");
  } finally {
    ui.warn = warn;
  }
});

test("several pending paywalls are named in one hint, with a single promote command", async () => {
  const project = scaffold(["alpha", "beta", "gamma"]);
  const fake = await fakeApi({
    live: {
      body: {
        id: "2080",
        version: 11,
        paywall_url: `https://r/x/headless/2080/${"c".repeat(64)}.html`,
      },
    },
  });
  const load = async () => frameworkFor(project);
  const warnings: string[] = [];
  const warn = ui.warn;
  ui.warn = (message: string) => warnings.push(message);

  try {
    await runPushPipeline(contextFor(fake.api), { promote: false, load });
    warnings.length = 0;
    await runPushPipeline(contextFor(fake.api), { promote: true, load });

    assert.equal(warnings.length, 1, "one hint, not one per paywall");
    assert.equal(
      warnings[0],
      [
        "These 3 paywalls are pushed but not live:",
        "  alpha",
        "  beta",
        "  gamma",
        "",
        "  superwall promote --id alpha,beta,gamma",
      ].join("\n"),
    );
  } finally {
    ui.warn = warn;
  }
});

const declaring = (
  project: FrameworkProject,
  platforms: Record<string, string[] | undefined>,
  over: Partial<Framework> = {},
  steps: string[] = [],
): Framework => ({
  ...frameworkFor(project, over, steps),
  studioProject: async () => ({
    surfaces: project.surfaces.map((surface) => ({
      kind: surface.kind,
      id: surface.id,
      products: {},
      platforms: platforms[surface.id],
    })),
  }),
});

test("a surface declared for two platforms pushes one version per app, each built against its own asset host", async () => {
  const project = scaffold();
  writeApp(project.superwallDir, "android", "43");
  writeBinding(project.superwallDir, "paywall", "plus-upgrade", "android", { paywallId: "3080" });
  const fake = await fakeApi();
  const hosts: (string | undefined)[] = [];

  await runPushPipeline(contextFor(fake.api), {
    promote: true,
    load: async () =>
      declaring(
        project,
        { "plus-upgrade": ["ios", "android"] },
        {
          buildSnapshot: async (_project, _surface, options) => {
            hosts.push(options?.assetBaseUrl);
            return built();
          },
        },
      ),
  });

  assert.deepEqual(hosts, [
    "https://user-content.superwalleditor.com/user-content/hl/42",
    "https://user-content.superwalleditor.com/user-content/hl/43",
  ]);
  assert.equal(fake.calls.filter((call) => call === "versions").length, 2);
  assert.equal(fake.calls.filter((call) => call === "promote").length, 2);
  assert.deepEqual(readLock(project.superwallDir).paywalls["plus-upgrade"], {
    ios: { paywallId: "2080", snapshot: "abcdef0123456789" },
    android: { paywallId: "3080", snapshot: "abcdef0123456789" },
  });
});

test("--platform narrows a multi-platform push to one app", async () => {
  const project = scaffold();
  writeApp(project.superwallDir, "android", "43");
  writeBinding(project.superwallDir, "paywall", "plus-upgrade", "android", { paywallId: "3080" });
  const fake = await fakeApi();
  const steps: string[] = [];

  await runPushPipeline(contextFor(fake.api), {
    platforms: ["android"],
    promote: false,
    load: async () => declaring(project, { "plus-upgrade": ["ios", "android"] }, {}, steps),
  });

  assert.deepEqual(steps, ["build"]);
  assert.equal(fake.calls.filter((call) => call === "versions").length, 1);
  const lock = readLock(project.superwallDir).paywalls["plus-upgrade"];
  assert.equal(lock?.android?.snapshot, "abcdef0123456789");
  assert.equal(lock?.ios?.snapshot, undefined);
});

test("a second platform named in config.ts binds its app on the fly when the account has exactly one", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    projects: {
      body: {
        data: [
          {
            id: "9",
            applications: [
              { id: "42", platform: "ios" },
              { id: "43", platform: "android" },
            ],
          },
        ],
      },
    },
  });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => declaring(project, { "plus-upgrade": ["ios", "android"] }),
  });

  const lock = readLock(project.superwallDir);
  assert.deepEqual(lock.apps, { ios: "42", android: "43" });
  assert.equal(
    lock.paywalls["plus-upgrade"]?.android?.paywallId,
    "9",
    "created on the android app",
  );
  assert.equal(fake.calls.filter((call) => call === "versions").length, 2);
});

test("a surface that names no platform while the project has several stops before anything is built", async () => {
  const project = scaffold(["plus-upgrade", "quiet"]);
  writeApp(project.superwallDir, "android", "43");
  const fake = await fakeApi();
  const steps: string[] = [];

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () => declaring(project, { "plus-upgrade": ["ios"] }, {}, steps),
    }),
    /`quiet` doesn't say which platforms it's for[\s\S]*ios, android/,
  );
  assert.deepEqual(steps, []);
  assert.deepEqual(
    fake.calls,
    [],
    "both apps are already in the lock, so nothing is even looked up",
  );
});

test("each platform's version carries its own product ids and store", async () => {
  const project = scaffold();
  writeApp(project.superwallDir, "android", "43");
  writeBinding(project.superwallDir, "paywall", "plus-upgrade", "android", { paywallId: "3080" });
  const fake = await fakeApi({
    products: {
      body: {
        data: [
          { identifier: "pro_5999_year", price: { amount: 5999, currency: "USD" } },
          { identifier: "pro_5999_year_play", price: { amount: 5999, currency: "USD" } },
        ],
      },
    },
  });
  const bodies: string[] = [];

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      declaring(
        project,
        { "plus-upgrade": ["ios", "android"] },
        {
          buildSnapshot: async (_project, _surface, options) =>
            built({
              products: {
                annual: options?.platform === "android" ? "pro_5999_year_play" : "pro_5999_year",
              },
            }),
        },
      ),
  });

  bodies.push(fake.bodies.versions ?? "");
  const last: unknown = JSON.parse(bodies[0] ?? "{}");
  assert.deepEqual(Reflect.get(Object(last), "products"), [
    { store: "play-store", identifier: "pro_5999_year_play", reference_name: "annual" },
  ]);
});

test("a product the catalogue records as custom is pushed as custom, and the push says so", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    products: {
      body: {
        data: [
          { identifier: "elite1w", platform: "ios", store: "app_store" },
          { identifier: "stripe_elite1w", platform: "ios", store: "custom" },
        ],
      },
    },
  });
  const calls: RendererCall[] = [];
  useRenderer(recordingRenderer(calls));

  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () =>
        frameworkFor(project, {
          buildSnapshot: async () =>
            built({ products: { primary: "elite1w", stripePrimary: "stripe_elite1w" } }),
        }),
    });
  } finally {
    selectRenderer({ mode: "json" });
  }

  const body: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  assert.deepEqual(Reflect.get(Object(body), "products"), [
    { store: "app-store", identifier: "elite1w", reference_name: "primary" },
    { store: "custom", identifier: "stripe_elite1w", reference_name: "stripePrimary" },
  ]);
  assert.ok(
    calls.some(
      (call) => typeof call.value === "string" && call.value.includes("stripePrimary → custom"),
    ),
  );
});

test("the build is handed each product's stores, so a custom store product can be priced on a web page", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    products: {
      body: {
        data: [
          { identifier: "acme_monthly", platform: "ios", store: "custom", price: { amount: 999, currency: "USD" } },
          { identifier: "pro_year", platform: "ios", store: "app_store" },
        ],
      },
    },
  });
  const stores: unknown[] = [];

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async (_project, _surface, options) => {
          stores.push(options?.stores);
          return built({ products: { monthly: "acme_monthly", annual: "pro_year" } });
        },
      }),
  });

  assert.deepEqual(stores[0], { acme_monthly: ["custom"], pro_year: ["app-store"] });
});

test("the build is handed the project's catalogue, so a Stripe product can be priced on device", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    products: {
      body: { data: [{ identifier: "live:price_1:14days-free", platform: "stripe", price: { amount: 5999, currency: "USD" } }] },
    },
  });
  const catalogues: unknown[] = [];

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async (_project, _surface, options) => {
          catalogues.push(options?.catalogue);
          return built({ products: { card14: "live:price_1:14days-free" } });
        },
      }),
  });

  assert.equal(
    Reflect.get(Object(Reflect.get(Object(catalogues[0]), "live:price_1:14days-free")), "price"),
    "$59.99",
  );
  const body: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  assert.deepEqual(Reflect.get(Object(body), "products"), [
    { store: "stripe", identifier: "live:price_1:14days-free", reference_name: "card14" },
  ]);
});

test("the settings a build resolves from config.ts travel with the version", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  const settings = {
    presentation_style: { type: "POPUP" as const, width: 80, height: 60, corner_radius: 15 },
    feature_gating: "gated" as const,
    on_device_cache: true,
    scroll_enabled: false,
    game_controller_enabled: false,
    introductory_offer_eligibility: "always_eligible" as const,
  };

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project, { buildSnapshot: async () => built({ settings }) }),
  });

  const version: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  for (const [key, value] of Object.entries(settings)) {
    assert.deepEqual(Reflect.get(Object(version), key), value, key);
  }
});

test("the locales a surface speaks travel with the version", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async () => built({ locales: ["de", "en", "es"] }),
      }),
  });

  const version: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  assert.deepEqual(Reflect.get(Object(version), "locales"), ["de", "en", "es"]);
});

test("a surface with no catalogs sends no locales at all", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project, { buildSnapshot: async () => built({ locales: [] }) }),
  });

  const version: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  assert.equal("locales" in Object(version), false);
});

test("an app in an organization the account doesn't belong to still has its products checked", async () => {
  const project = scaffold();
  const fake = await fakeApi({
    projects: {
      body: {
        data: [],
        has_more: false,
        id: "9",
        organization_id: 1,
        applications: [{ id: "42" }],
      },
    },
    paywalls: { body: { data: [{ project_id: "9" }] } },
    products: { body: { data: [] } },
  });

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () =>
        frameworkFor(project, {
          buildSnapshot: async () => built({ products: { annual: "pro_5999_year" } }),
        }),
    }),
    /plus-upgrade: annual → pro_5999_year/,
  );
  assert.ok(!fake.calls.includes("versions"));
});

test("a same-named paywall the lock doesn't bind stops the push, and the printed lock line resolves it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-pipeline-"));
  dirs.push(dir);
  writeApp(dir, "ios", "42");
  const project: FrameworkProject = {
    root: dir,
    superwallDir: dir,
    marker: "package.json",
    packageName: "acme-paywalls",
    surfaces: [surfaceOf("plus-upgrade")],
    diagnostics: [],
  };
  const fake = await fakeApi({
    paywalls: {
      body: { data: [{ id: 274523, identifier: "plus-upgrade", metadata: { headless: "true" } }] },
    },
  });

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () => frameworkFor(project),
    }),
    /already has a paywall `plus-upgrade` \(274523\)[\s\S]*"plus-upgrade": \{ "ios": \{ "paywallId": "274523" \} \}[\s\S]*rename the directory/,
  );
  assert.ok(!fake.calls.includes("versions"), "nothing is pushed to someone else's paywall");
  assert.ok(!fake.calls.includes("create"), "nor is a duplicate created behind the user's back");
  assert.deepEqual(readLock(dir).paywalls, {});

  writeBinding(dir, "paywall", "plus-upgrade", "ios", { paywallId: "274523" });
  fake.calls.length = 0;
  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project),
  });
  assert.ok(fake.calls.includes("versions"));
});

test("a version whose source failed is retried on the next push, not skipped as already pushed", async () => {
  const project = scaffold();
  const fake = await fakeApi({ link: { status: 422, body: { message: "not yet" } } });
  const load = async () => frameworkFor(project);

  await assert.rejects(runPushPipeline(contextFor(fake.api), { promote: false, load }), /not yet/);
  assert.deepEqual(readLock(project.superwallDir).paywalls["plus-upgrade"]?.ios, {
    paywallId: "2080",
    snapshot: "abcdef0123456789",
    sourcePending: 7,
  });

  delete fake.routes.link;
  fake.calls.length = 0;
  await runPushPipeline(contextFor(fake.api), { promote: false, load });

  assert.deepEqual(
    fake.calls.filter((call) => call !== "projects"),
    ["products", "live", "history", "access", "link"],
  );
  assert.deepEqual(readLock(project.superwallDir).paywalls["plus-upgrade"]?.ios, {
    paywallId: "2080",
    snapshot: "abcdef0123456789",
  });
});

test("publish after a source failure finishes the source before promoting, and never hints a bare promote", async () => {
  const project = scaffold();
  const fake = await fakeApi({ link: { status: 422, body: { message: "not yet" } } });
  const load = async () => frameworkFor(project);
  const warnings: string[] = [];
  const warn = ui.warn;
  ui.warn = (message: string) => warnings.push(message);

  try {
    await assert.rejects(runPushPipeline(contextFor(fake.api), { promote: false, load }));
    delete fake.routes.link;
    fake.calls.length = 0;
    warnings.length = 0;
    await runPushPipeline(contextFor(fake.api), { promote: true, load });

    assert.deepEqual(
      fake.calls.filter((call) => call !== "projects"),
      ["products", "live", "history", "access", "link", "promote"],
    );
    assert.deepEqual(JSON.parse(fake.bodies.promote ?? "{}"), { version: 7 });
    assert.deepEqual(warnings, []);
  } finally {
    ui.warn = warn;
  }
});

test("without git nothing is created — the version would have no source", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  const savedPath = process.env.PATH;
  process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-no-git-"));
  dirs.push(process.env.PATH);

  try {
    await assert.rejects(
      runPushPipeline(contextFor(fake.api), { promote: true, load: async () => frameworkFor(project) }),
      /requires git/,
    );
  } finally {
    process.env.PATH = savedPath;
  }
  assert.ok(!fake.calls.includes("versions"));
});

test("a source tree over the size limit fails before any version exists", async () => {
  const project = scaffold();
  const fd = fs.openSync(path.join(project.superwallDir, "dump.bin"), "w");
  fs.ftruncateSync(fd, 300 * 1024 * 1024);
  fs.closeSync(fd);
  const fake = await fakeApi();

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) }),
    /over the 250 MB limit[\s\S]*dump\.bin/,
  );
  assert.ok(!fake.calls.includes("versions"));
});

test("--overwrite-source replaces this paywall's source in a repo this project never synced with, keeping shared files it lacks", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-pipeline-other-"));
  dirs.push(other);
  execFileSync("git", ["clone", "--quiet", fake.bare, other]);
  fs.mkdirSync(path.join(other, "paywalls/plus-upgrade"), { recursive: true });
  fs.writeFileSync(path.join(other, "paywalls/plus-upgrade/old.ts"), "theirs\n");
  fs.mkdirSync(path.join(other, "components"), { recursive: true });
  fs.writeFileSync(path.join(other, "components/theirs.tsx"), "theirs\n");
  execFileSync("git", ["-C", other, "add", "-A"]);
  execFileSync("git", ["-C", other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "theirs"]);
  execFileSync("git", ["-C", other, "push", "--quiet", "origin", "HEAD:main"]);
  const load = async () => frameworkFor(project);

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), { promote: false, load }),
    /paywalls\/plus-upgrade\/old\.ts[\s\S]*--overwrite-source/,
  );

  await runPushPipeline(contextFor(fake.api), { promote: false, overwriteSource: true, load });
  const tracked = execFileSync("git", ["--git-dir", fake.bare, "ls-tree", "-r", "--name-only", "main"], {
    encoding: "utf8",
  });
  assert.ok(!tracked.includes("paywalls/plus-upgrade/old.ts"));
  assert.match(tracked, /components\/theirs\.tsx/);
  assert.match(tracked, /superwall\.lock/);
});

const shownAt = (bare: string, relative: string): string =>
  execFileSync("git", ["--git-dir", bare, "show", `main:${relative}`], { encoding: "utf8" });

function teammateCommit(bare: string, files: Record<string, string>): void {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-pipeline-teammate-"));
  dirs.push(work);
  execFileSync("git", ["clone", "--quiet", bare, work], { stdio: "ignore" });
  for (const [relative, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(work, relative)), { recursive: true });
    fs.writeFileSync(path.join(work, relative), content);
  }
  execFileSync("git", ["-C", work, "add", "-A"]);
  execFileSync("git", ["-C", work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "teammate"]);
  execFileSync("git", ["-C", work, "push", "--quiet", "origin", "HEAD:main"]);
}

test("--overwrite-source replaces only the pushed paywall: a teammate's other paywall stays", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  teammateCommit(fake.bare, {
    "paywalls/plus-upgrade/config.ts": "theirs\n",
    "paywalls/b/config.ts": "b\n",
  });
  fs.mkdirSync(path.join(project.superwallDir, "paywalls/plus-upgrade"), { recursive: true });
  fs.writeFileSync(path.join(project.superwallDir, "paywalls/plus-upgrade/config.ts"), "mine\n");
  const load = async () => frameworkFor(project);

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), { promote: false, load }),
    /paywalls\/plus-upgrade\/config\.ts[\s\S]*superwall pull[\s\S]*--overwrite-source/,
  );
  await runPushPipeline(contextFor(fake.api), { promote: false, overwriteSource: true, load });

  assert.equal(shownAt(fake.bare, "paywalls/plus-upgrade/config.ts"), "mine\n");
  assert.equal(shownAt(fake.bare, "paywalls/b/config.ts"), "b\n");
});

test("with no sync point, publishing one paywall keeps a teammate's other paywall and promotes", async () => {
  const project = scaffold(["a"]);
  const fake = await fakeApi();
  teammateCommit(fake.bare, { "paywalls/b/config.ts": "b\n" });
  fs.mkdirSync(path.join(project.superwallDir, "paywalls/a"), { recursive: true });
  fs.writeFileSync(path.join(project.superwallDir, "paywalls/a/config.ts"), "a\n");

  await runPushPipeline(contextFor(fake.api), { promote: true, load: async () => frameworkFor(project) });

  assert.ok(fake.calls.includes("promote"));
  assert.equal(shownAt(fake.bare, "paywalls/b/config.ts"), "b\n");
  assert.equal(shownAt(fake.bare, "paywalls/a/config.ts"), "a\n");
  assert.equal(readLock(project.superwallDir).paywalls.a?.ios?.sourcePending, undefined);
});

test("Nick's case: a teammate's newer version blocks publish until `superwall pull`, then publish and promote land", async () => {
  const fake = await fakeApi();
  const root = writeFakeFrameworkProject();
  dirs.push(root);
  const jom = scaffold(["pro", "b"]);
  fs.copyFileSync(path.join(root, "package.json"), path.join(jom.superwallDir, "package.json"));
  for (const id of ["pro", "b"]) {
    fs.mkdirSync(path.join(jom.superwallDir, "paywalls", id), { recursive: true });
    fs.writeFileSync(path.join(jom.superwallDir, "paywalls", id, "config.ts"), `jom ${id} v3\n`);
  }
  await runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(jom) });

  writeApp(root, "ios", "42");
  writeBinding(root, "paywall", "pro", "ios", { paywallId: "2080", snapshot: "nick-v2" });
  fs.mkdirSync(path.join(root, "paywalls/pro"), { recursive: true });
  fs.writeFileSync(path.join(root, "paywalls/pro/config.ts"), "nick pro v2\n");
  const nick: FrameworkProject = {
    root,
    superwallDir: root,
    marker: "package.json",
    packageName: "acme-paywalls",
    surfaces: [surfaceOf("pro")],
    diagnostics: [],
  };
  const load = async () => frameworkFor(nick);
  const ctx = { interactive: false } as Parameters<typeof runPull>[0];

  fake.calls.length = 0;
  await assert.rejects(
    runPushPipeline(contextFor(fake.api), { promote: true, load }),
    /paywalls\/pro\/config\.ts[\s\S]*Run `superwall pull`/,
  );
  assert.ok(!fake.calls.includes("promote"), "a version with no source never goes live");
  assert.equal(readLock(root).paywalls.pro?.ios?.sourcePending, 7);

  await assert.rejects(
    runPull(ctx, { args: { dir: root }, flags: { platform: [], theirs: false } }),
    /both changed paywalls\/pro\/config\.ts, so nothing was pulled/,
  );
  assert.equal(fs.readFileSync(path.join(root, "paywalls/pro/config.ts"), "utf8"), "nick pro v2\n");

  await runPull(ctx, { args: { dir: root }, flags: { platform: [], theirs: true } });
  assert.equal(fs.readFileSync(path.join(root, "paywalls/pro/config.ts"), "utf8"), "jom pro v3\n");
  assert.equal(fs.readFileSync(path.join(root, "paywalls/b/config.ts"), "utf8"), "jom b v3\n");
  const pulled = readLock(root);
  assert.equal(pulled.paywalls.b?.ios?.paywallId, "2081");
  assert.equal(pulled.paywalls.pro?.ios?.sourcePending, 7, "the unfinished version stays pending");
  assert.ok(pulled.sources?.["org1-app42"]);

  fs.writeFileSync(path.join(root, "paywalls/pro/config.ts"), "nick pro v4 on jom v3\n");
  fake.calls.length = 0;
  await runPushPipeline(contextFor(fake.api), { promote: true, load });

  assert.ok(fake.calls.includes("promote"));
  assert.equal(shownAt(fake.bare, "paywalls/pro/config.ts"), "nick pro v4 on jom v3\n");
  assert.equal(shownAt(fake.bare, "paywalls/b/config.ts"), "jom b v3\n");
  assert.equal(readLock(root).paywalls.pro?.ios?.sourcePending, undefined);
});

const unchanged = {
  live: { body: { id: "2080", version: 7, paywall_url: `https://r/x/headless/2080/${"a".repeat(64)}.html` } },
};
/** The calls after the catalogue lookups, whose count depends on what earlier tests cached. */
const writes = (fake: Fake) => fake.calls.filter((call) => call !== "projects" && call !== "products");
const sameBuild = (project: FrameworkProject) => async () =>
  frameworkFor(project, { buildSnapshot: async () => built({ snapshotId: "a".repeat(64) }) });

test("--existing skips a surface superwall.lock does not bind instead of creating it", async () => {
  const project = scaffold(["bound"]);
  project.surfaces.push(surfaceOf("fresh"));
  const fake = await fakeApi();
  const calls: RendererCall[] = [];
  useRenderer(recordingRenderer(calls));

  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: false,
      existing: true,
      load: async () => frameworkFor(project),
    });
  } finally {
    selectRenderer({ mode: "json" });
  }

  assert.ok(!fake.calls.includes("create"));
  assert.equal(fake.calls.filter((call) => call === "versions").length, 1);
  assert.equal(readLock(project.superwallDir).paywalls.fresh, undefined);
  assert.ok(JSON.stringify(calls).includes("fresh skipped"));
});

test("--source pushes the project source on its own when no paywall built differently", async () => {
  const project = scaffold();
  fs.mkdirSync(path.join(project.superwallDir, "design"));
  fs.writeFileSync(path.join(project.superwallDir, "DESIGN.md"), "# Design system\n");
  const fake = await fakeApi(unchanged);

  await runPushPipeline(contextFor(fake.api), { promote: true, source: true, message: "Docs", load: sameBuild(project) });

  assert.deepEqual(writes(fake), ["live", "history", "access"]);
  const log = execFileSync("git", ["--git-dir", fake.bare, "log", "-1", "--format=%B", "main"], { encoding: "utf8" });
  assert.match(log, /^publish project source\n\nDocs\n/);
  const tracked = execFileSync("git", ["--git-dir", fake.bare, "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" });
  assert.match(tracked, /DESIGN\.md/);

  fake.calls.length = 0;
  await runPushPipeline(
    { ...contextFor(fake.api), outputMode: "rich" },
    { promote: false, source: true, load: sameBuild(project) },
  );
  assert.deepEqual(writes(fake), ["live", "history", "access"], "nothing new: the source is unchanged");
});

test("--source rides along with a paywall that changed: one source push, linked to its version", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), { promote: false, source: true, load: async () => frameworkFor(project) });

  assert.deepEqual(writes(fake), ["live", "versions", "access", "link"]);
});

test("--source needs a paywall on Superwall to push through, and a source tree it can send", async () => {
  const project = scaffold([]);
  project.surfaces.push(surfaceOf("fresh"));
  const fake = await fakeApi(unchanged);

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), { promote: false, existing: true, source: true, load: sameBuild(project) }),
    /--source needs a paywall that is already on Superwall/,
  );

  const big = scaffold();
  const fd = fs.openSync(path.join(big.superwallDir, "dump.bin"), "w");
  fs.ftruncateSync(fd, 300 * 1024 * 1024);
  fs.closeSync(fd);
  await assert.rejects(
    runPushPipeline(contextFor(fake.api), { promote: false, source: true, load: sameBuild(big) }),
    /over the 250 MB limit/,
  );
});

test("a literal a design token holds is a warning, never a stop", async () => {
  const project = scaffold();
  fs.mkdirSync(path.join(project.superwallDir, "design"));
  fs.writeFileSync(path.join(project.superwallDir, "design", "tokens.css"), ":root { --color-accent: #46d7d4; }\n");
  const surface = project.surfaces[0]!;
  surface.dir = path.join(project.superwallDir, "paywalls", surface.id);
  fs.mkdirSync(path.join(surface.dir, "app"), { recursive: true });
  fs.writeFileSync(path.join(surface.dir, "app", "theme.css"), ".a { color: #46d7d4; }\n");
  const fake = await fakeApi();
  const calls: RendererCall[] = [];
  useRenderer(recordingRenderer(calls));

  try {
    await runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) });
  } finally {
    selectRenderer({ mode: "json" });
  }

  assert.ok(JSON.stringify(calls).includes("var(--color-accent)"));
  assert.ok(fake.calls.includes("versions"));
});

test("--existing skips a platform superwall.lock does not bind without asking for an app on it", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  const calls: RendererCall[] = [];
  useRenderer(recordingRenderer(calls));

  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: false,
      existing: true,
      load: async () => declaring(project, { "plus-upgrade": ["ios", "android"] }),
    });
  } finally {
    selectRenderer({ mode: "json" });
  }

  assert.equal(fake.calls.filter((call) => call === "versions").length, 1);
  assert.deepEqual(readLock(project.superwallDir).apps, { ios: "42" });
  assert.ok(JSON.stringify(calls).includes("plus-upgrade skipped"));
});

test("--platform android --existing --id pushes past orphaned iOS bindings and an unbound folder outside --id", async () => {
  const project = scaffold([]);
  writeApp(project.superwallDir, "android", "8982");
  writeBinding(project.superwallDir, "paywall", "pingo-b-usa", "ios", { paywallId: "292367" });
  writeBinding(project.superwallDir, "paywall", "pingo-pro-best-android", "android", { paywallId: "301189" });
  project.surfaces.push(surfaceOf("pingo-pro-best-android"), surfaceOf("unrelated-android"));
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    existing: true,
    ids: ["pingo-pro-best-android"],
    platforms: ["android"],
    load: async () =>
      declaring(project, { "pingo-pro-best-android": ["android"], "unrelated-android": ["android"] }),
  });

  assert.equal(fake.calls.filter((call) => call === "versions").length, 1);
  assert.ok(!fake.calls.includes("create"));
  const lock = readLock(project.superwallDir);
  assert.equal(lock.paywalls["pingo-b-usa"]?.ios?.paywallId, "292367");
  assert.equal(lock.paywalls["unrelated-android"], undefined);
});

test("a push without --platform ignores an orphan bound only for a platform its surfaces don't target", async () => {
  const project = scaffold();
  writeApp(project.superwallDir, "android", "43");
  writeBinding(project.superwallDir, "paywall", "gone-ios", "ios", { paywallId: "292367" });
  project.surfaces.push(surfaceOf("fresh-android"));
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    ids: ["fresh-android"],
    load: async () => declaring(project, { "plus-upgrade": ["ios"], "fresh-android": ["android"] }),
  });

  assert.ok(fake.calls.includes("create"));
  const lock = readLock(project.superwallDir);
  assert.equal(lock.paywalls["gone-ios"]?.ios?.paywallId, "292367");
  assert.ok(lock.paywalls["fresh-android"]?.android);
});

test("a push without --platform still refuses an orphan bound for a platform its surfaces target", async () => {
  const project = scaffold();
  writeApp(project.superwallDir, "android", "43");
  writeBinding(project.superwallDir, "paywall", "gone-android", "android", { paywallId: "3080" });
  project.surfaces.push(surfaceOf("fresh-android"));
  const fake = await fakeApi();

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      ids: ["fresh-android"],
      load: async () => declaring(project, { "plus-upgrade": ["ios"], "fresh-android": ["android"] }),
    }),
    (error: Error) =>
      /Cannot tell whether these are new or renamed/.test(error.message) &&
      /--rename gone-android=fresh-android/.test(error.message),
  );
  assert.deepEqual(fake.calls, []);
});

test("--existing with nothing bound pushes nothing and binds no app", async () => {
  const project = scaffold([]);
  project.surfaces.push(surfaceOf("fresh"));
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    existing: true,
    platforms: ["android"],
    load: async () => declaring(project, { fresh: ["ios", "android"] }),
  });

  assert.deepEqual(fake.calls, []);
  assert.deepEqual(readLock(project.superwallDir).apps, { ios: "42" });
});

test("--existing --platform skips a requested platform the surface declares but superwall.lock does not bind", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  const calls: RendererCall[] = [];
  useRenderer(recordingRenderer(calls));

  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: false,
      existing: true,
      platforms: ["android"],
      load: async () => declaring(project, { "plus-upgrade": ["ios", "android"] }),
    });
    writeApp(project.superwallDir, "android", "43");
    await runPushPipeline(contextFor(fake.api), {
      promote: false,
      existing: true,
      platforms: ["android"],
      load: async () => declaring(project, { "plus-upgrade": ["ios", "android"] }),
    });
  } finally {
    selectRenderer({ mode: "json" });
  }

  assert.deepEqual(fake.calls, []);
  assert.ok(JSON.stringify(calls).includes("plus-upgrade skipped"));
});

test("--existing --platform still refuses a surface without `platforms` once several apps are bound", async () => {
  const project = scaffold();
  writeApp(project.superwallDir, "android", "43");
  const fake = await fakeApi();

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      existing: true,
      platforms: ["ios"],
      load: async () => declaring(project, {}),
    }),
    /doesn't say which platforms it's for/,
  );
  assert.deepEqual(fake.calls, []);
});

const twoApps = (project: FrameworkProject) => {
  writeApp(project.superwallDir, "android", "43");
  writeBinding(project.superwallDir, "paywall", "plus-upgrade", "android", { paywallId: "3080" });
};

test("--source pushes every app's source repo, through one of its paywalls", async () => {
  const project = scaffold();
  twoApps(project);
  const fake = await fakeApi(unchanged);

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    source: true,
    load: async () => declaring(project, { "plus-upgrade": ["ios", "android"] }, { buildSnapshot: async () => built({ snapshotId: "a".repeat(64) }) }),
  });

  assert.deepEqual(
    fake.paths.filter((url) => url.endsWith("/source-access")),
    ["/v2/paywalls/2080/source-access", "/v2/paywalls/3080/source-access"],
  );
  assert.ok(!fake.calls.includes("versions"));
});

test("--source still pushes the source of an app whose paywall did not change when another app's did", async () => {
  const project = scaffold();
  twoApps(project);
  const fake = await fakeApi(unchanged);

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    source: true,
    load: async () =>
      declaring(
        project,
        { "plus-upgrade": ["ios", "android"] },
        {
          buildSnapshot: async (_project, _surface, options) =>
            built({ snapshotId: options?.platform === "android" ? "a".repeat(64) : "b".repeat(64) }),
        },
      ),
  });

  assert.deepEqual(
    fake.paths.filter((url) => url.endsWith("/source-access") || url.endsWith("/source-commit")),
    [
      "/v2/paywalls/2080/source-access",
      "/v2/paywalls/2080/versions/7/source-commit",
      "/v2/paywalls/3080/source-access",
    ],
  );
});

test("push sends the pre-rendered teleport pages with the version and prints the pre-render's warnings", async () => {
  const project = scaffold();
  const fake = await fakeApi();
  const calls: RendererCall[] = [];
  useRenderer(recordingRenderer(calls));

  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () =>
        frameworkFor(project, {
          buildSnapshot: async () =>
            built({
              teleportPages: [
                { key: "en/annual/1", html: "<main>annual</main>" },
                { key: "en/__none__/0", html: "<main>none</main>" },
              ],
              warnings: ["Some teleport pages were not pre-rendered: `de/annual/1` threw."],
            }),
        }),
    });
  } finally {
    selectRenderer({ mode: "json" });
  }

  const body: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  assert.deepEqual(Reflect.get(Object(body), "teleport_pages"), [
    { key: "en/annual/1", html: "<main>annual</main>" },
    { key: "en/__none__/0", html: "<main>none</main>" },
  ]);
  const printed = JSON.stringify(calls);
  assert.ok(printed.includes("2 pre-rendered"));
  assert.ok(printed.includes("`de/annual/1` threw."));
});

test("push sends no teleport_pages for a build without them", async () => {
  const project = scaffold();
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project, { buildSnapshot: async () => built({ teleportPages: [] }) }),
  });

  const body: unknown = JSON.parse(fake.bodies.versions ?? "{}");
  assert.equal(Reflect.has(Object(body), "teleport_pages"), false);
});

test("a name changed in config.ts renames the paywall once the version is pushed", async () => {
  const project = scaffold();
  const fake = await fakeApi({ live: { body: { id: "2080", name: "Old label" } } });
  const calls: RendererCall[] = [];

  useRenderer(recordingRenderer(calls));
  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: true,
      load: async () => frameworkFor(project),
    });
  } finally {
    selectRenderer({ mode: "json" });
  }

  assert.deepEqual(fake.calls.slice(-3), ["link", "promote", "rename"]);
  assert.equal(fake.paths.at(-1), "/v2/paywalls/2080");
  assert.deepEqual(JSON.parse(fake.bodies.rename ?? "{}"), { name: "Pro" });
  assert.match(JSON.stringify(calls), /Renamed `Old label` → `Pro`/);
});

test("a name that already matches sends no rename", async () => {
  const project = scaffold();
  const fake = await fakeApi({ live: { body: { id: "2080", name: "Pro" } } });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project, { buildSnapshot: async () => built({ name: "  Pro " }) }),
  });

  assert.ok(!fake.calls.includes("rename"));
});

test("a name-only change renames the paywall even though the build is unchanged", async () => {
  const project = scaffold();
  const snapshot = "a".repeat(64);
  const fake = await fakeApi({
    live: {
      body: {
        id: "2080",
        name: "Old label",
        version: 7,
        paywall_url: `https://r/x/headless/2080/${snapshot}.html`,
      },
    },
  });
  const calls: RendererCall[] = [];

  useRenderer(recordingRenderer(calls));
  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: true,
      load: async () =>
        frameworkFor(project, {
          buildSnapshot: async () => built({ name: "New label", snapshotId: snapshot }),
        }),
    });
  } finally {
    selectRenderer({ mode: "json" });
  }

  assert.deepEqual(fake.calls.slice(-3), ["live", "history", "rename"]);
  assert.ok(!fake.calls.includes("versions"), "no new version for a name-only change");
  assert.deepEqual(JSON.parse(fake.bodies.rename ?? "{}"), { name: "New label" });
  const printed = JSON.stringify(calls);
  assert.match(printed, /Renamed `Old label` → `New label`/);
  assert.match(printed, /1 paywall renamed\./);
});

test("a blank name in the build leaves the paywall's name alone", async () => {
  const project = scaffold();
  const fake = await fakeApi({ live: { body: { id: "2080", name: "Old label" } } });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project, { buildSnapshot: async () => built({ name: " " }) }),
  });

  assert.ok(!fake.calls.includes("rename"));
});

test("a paywall with no name on Superwall yet is named, not renamed", async () => {
  const project = scaffold();
  const fake = await fakeApi({ live: { body: { id: "2080", name: null } } });
  const calls: RendererCall[] = [];

  useRenderer(recordingRenderer(calls));
  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () => frameworkFor(project),
    });
  } finally {
    selectRenderer({ mode: "json" });
  }

  assert.match(JSON.stringify(calls), /Named `Pro`/);
});

test("the summary counts a paywall renamed without a new version apart from the ones pushed", async () => {
  const project = scaffold(["plus-upgrade", "winback"]);
  const snapshot = "a".repeat(64);
  const fake = await fakeApi({
    live: {
      body: { id: "2080", name: "Old label", version: 7, paywall_url: `https://r/x/headless/2080/${snapshot}.html` },
    },
  });
  const calls: RendererCall[] = [];

  useRenderer(recordingRenderer(calls));
  try {
    await runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () =>
        frameworkFor(project, {
          buildSnapshot: async (_project, surface) =>
            built({ snapshotId: surface.id === "plus-upgrade" ? snapshot : "b".repeat(64) }),
        }),
    });
  } finally {
    selectRenderer({ mode: "json" });
  }

  assert.equal(fake.calls.filter((kind) => kind === "versions").length, 1);
  assert.equal(fake.calls.filter((kind) => kind === "rename").length, 2);
  assert.match(JSON.stringify(calls), /1 paywall pushed · 1 renamed · run/);
});

function unboundProject(ids: string[], bound: Record<string, string> = {}): FrameworkProject {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-pipeline-"));
  dirs.push(dir);
  writeApp(dir, "ios", "42");
  for (const [id, paywallId] of Object.entries(bound)) {
    writeBinding(dir, "paywall", id, "ios", { paywallId });
  }
  for (const id of ids) {
    fs.mkdirSync(path.join(dir, "paywalls", id), { recursive: true });
    fs.writeFileSync(path.join(dir, "paywalls", id, "config.ts"), `mine ${id}\n`);
  }
  return {
    root: dir,
    superwallDir: dir,
    marker: "package.json",
    packageName: "acme-paywalls",
    surfaces: ids.map((id) => surfaceOf(id)),
    diagnostics: [],
  };
}

const headlessApp = { paywalls: { body: { data: [{ id: 555, identifier: "other", metadata: { headless: "true" } }] } } };
const remoteHead = (bare: string): string =>
  execFileSync("git", ["--git-dir", bare, "rev-parse", "main"], { encoding: "utf8" }).trim();

test("a source repo that differs with no sync point refuses a new paywall before it is created", async () => {
  const project = unboundProject(["b", "c"]);
  const fake = await fakeApi(headlessApp);
  teammateCommit(fake.bare, { "paywalls/b/config.ts": "theirs\n" });
  const lockBefore = fs.readFileSync(path.join(project.superwallDir, "superwall.lock"), "utf8");
  const head = remoteHead(fake.bare);

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) }),
    /paywalls\/b\/config\.ts[\s\S]*records no sync point[\s\S]*--overwrite-source/,
  );

  assert.ok(!fake.calls.includes("create"), "no empty paywall is left on the dashboard");
  assert.ok(!fake.calls.includes("versions"));
  assert.ok(fake.paths.includes("/v2/paywalls/555/source-access"), "the check goes through the app's own paywall");
  assert.equal(fs.readFileSync(path.join(project.superwallDir, "superwall.lock"), "utf8"), lockBefore);
  assert.equal(remoteHead(fake.bare), head, "nothing lands in the source repo");
});

test("the check before creating goes through a paywall superwall.lock binds in the app", async () => {
  const project = unboundProject(["a", "b"], { a: "2080" });
  const fake = await fakeApi();
  teammateCommit(fake.bare, { "paywalls/b/config.ts": "theirs\n" });

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), { promote: false, ids: ["b"], load: async () => frameworkFor(project) }),
    /records no sync point/,
  );

  assert.ok(!fake.calls.includes("create"));
  assert.ok(!fake.calls.includes("paywalls"), "a bound paywall needs no lookup");
  assert.ok(fake.paths.includes("/v2/paywalls/2080/source-access"));
  assert.equal(readLock(project.superwallDir).paywalls.b, undefined);
});

test("a source repo that agrees with the project lets a new paywall be created and pushed", async () => {
  const project = unboundProject(["b"]);
  const fake = await fakeApi(headlessApp);
  teammateCommit(fake.bare, { "paywalls/other/config.ts": "other\n" });

  await runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) });

  const access = fake.paths.indexOf("/v2/paywalls/555/source-access");
  assert.ok(access >= 0 && access < fake.calls.indexOf("create"), "the source is checked before the paywall exists");
  assert.equal(readLock(project.superwallDir).paywalls.b?.ios?.paywallId, "9");
  assert.equal(shownAt(fake.bare, "paywalls/b/config.ts"), "mine b\n");
  assert.equal(shownAt(fake.bare, "paywalls/other/config.ts"), "other\n");
});

test("--overwrite-source skips the check and creates the new paywall", async () => {
  const project = unboundProject(["b"]);
  const fake = await fakeApi(headlessApp);
  teammateCommit(fake.bare, { "paywalls/b/config.ts": "theirs\n" });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    overwriteSource: true,
    load: async () => frameworkFor(project),
  });

  assert.ok(fake.calls.includes("create"));
  assert.ok(!fake.paths.includes("/v2/paywalls/555/source-access"), "no check runs through another paywall");
  assert.equal(shownAt(fake.bare, "paywalls/b/config.ts"), "mine b\n");
});

test("a first push into an app with no headless paywall creates it with no check", async () => {
  const project = unboundProject(["b"]);
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) });

  assert.ok(fake.calls.indexOf("create") < fake.calls.indexOf("access"));
  assert.equal(readLock(project.superwallDir).paywalls.b?.ios?.sourcePending, undefined);
});

test("without git a new paywall is never created", async () => {
  const project = unboundProject(["b"]);
  const fake = await fakeApi();
  const savedPath = process.env.PATH;
  process.env.PATH = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-no-git-"));
  dirs.push(process.env.PATH);

  try {
    await assert.rejects(
      runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) }),
      /requires git/,
    );
  } finally {
    process.env.PATH = savedPath;
  }
  assert.ok(!fake.calls.includes("create"));
});

test("a source tree that cannot be sent stops a new paywall before it is created", async () => {
  const project = unboundProject(["b"]);
  const fd = fs.openSync(path.join(project.superwallDir, "dump.bin"), "w");
  fs.ftruncateSync(fd, 300 * 1024 * 1024);
  fs.closeSync(fd);
  const fake = await fakeApi();

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) }),
    /over the 250 MB limit/,
  );
  assert.ok(!fake.calls.includes("create"));
  assert.equal(readLock(project.superwallDir).paywalls.b, undefined);
});

const tracked = (bare: string): string[] =>
  execFileSync("git", ["--git-dir", bare, "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "");

function writeSurface(project: FrameworkProject, id: string, content = `${id}\n`): void {
  fs.mkdirSync(path.join(project.superwallDir, "paywalls", id), { recursive: true });
  fs.writeFileSync(path.join(project.superwallDir, "paywalls", id, "config.ts"), content);
}

async function removingStale<T>(work: () => Promise<T>): Promise<{ value: T; calls: RendererCall[] }> {
  const calls: RendererCall[] = [];
  useRenderer({ ...recordingRenderer(calls), select: async (value) => (calls.push({ method: "select", value }), "__remove__") });
  try {
    return { value: await work(), calls };
  } finally {
    selectRenderer({ mode: "json" });
  }
}

test("dropping a stale binding pushes the project source, so its folder leaves the shared source", async () => {
  const project = scaffold(["keep", "gone"]);
  writeSurface(project, "keep");
  writeSurface(project, "gone");
  const fake = await fakeApi(unchanged);
  await runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) });
  assert.ok(tracked(fake.bare).includes("paywalls/gone/config.ts"));

  fs.rmSync(path.join(project.superwallDir, "paywalls/gone"), { recursive: true });
  project.surfaces = [surfaceOf("keep")];
  fake.calls.length = 0;
  await removingStale(() =>
    runPushPipeline({ ...contextFor(fake.api), interactive: true }, { promote: false, load: sameBuild(project) }),
  );

  assert.deepEqual(writes(fake), ["live", "history", "access"], "no version: only the project source moves");
  assert.equal(readLock(project.superwallDir).paywalls.gone, undefined);
  assert.ok(!tracked(fake.bare).some((file) => file.startsWith("paywalls/gone/")));
  assert.equal(shownAt(fake.bare, "paywalls/keep/config.ts"), "keep\n");
  assert.equal(JSON.parse(shownAt(fake.bare, "superwall.lock")).paywalls.gone, undefined);
});

test("a rename with no new build pushes the project source, so the old folder leaves the shared source", async () => {
  const project = scaffold(["plus-upgrade"]);
  writeSurface(project, "plus-upgrade");
  const fake = await fakeApi(unchanged);
  await runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) });

  fs.renameSync(path.join(project.superwallDir, "paywalls/plus-upgrade"), path.join(project.superwallDir, "paywalls/pro-upgrade"));
  project.surfaces = [surfaceOf("pro-upgrade")];
  fake.calls.length = 0;
  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    renames: ["plus-upgrade=pro-upgrade"],
    load: sameBuild(project),
  });

  assert.ok(writes(fake).includes("access"));
  const files = tracked(fake.bare);
  assert.ok(!files.some((file) => file.startsWith("paywalls/plus-upgrade/")));
  assert.equal(shownAt(fake.bare, "paywalls/pro-upgrade/config.ts"), "plus-upgrade\n");
  assert.ok(JSON.parse(shownAt(fake.bare, "superwall.lock")).paywalls["pro-upgrade"]);
});

test("a rename with no new build lands its new folder even when another paywall pushed a version", async () => {
  const project = scaffold(["a", "c"]);
  writeSurface(project, "a");
  writeSurface(project, "c");
  const fake = await fakeApi(unchanged);
  await runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) });

  fs.renameSync(path.join(project.superwallDir, "paywalls/a"), path.join(project.superwallDir, "paywalls/b"));
  writeSurface(project, "c", "c changed\n");
  project.surfaces = [surfaceOf("b"), surfaceOf("c")];
  fake.calls.length = 0;
  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    renames: ["a=b"],
    load: async () =>
      frameworkFor(project, {
        buildSnapshot: async (_project, surface) =>
          built({ snapshotId: (surface.id === "c" ? "c" : "a").repeat(64) }),
      }),
  });

  const files = tracked(fake.bare);
  assert.ok(!files.some((file) => file.startsWith("paywalls/a/")));
  assert.equal(shownAt(fake.bare, "paywalls/b/config.ts"), "a\n");
  assert.equal(shownAt(fake.bare, "paywalls/c/config.ts"), "c changed\n");
  const lock = JSON.parse(shownAt(fake.bare, "superwall.lock"));
  assert.ok(lock.paywalls.b);
  assert.equal(lock.paywalls.a, undefined);
});

test("a plain push with nothing dropped or renamed leaves the source alone", async () => {
  const project = scaffold(["keep"]);
  writeSurface(project, "keep");
  const fake = await fakeApi(unchanged);

  await runPushPipeline(contextFor(fake.api), { promote: false, load: sameBuild(project) });

  assert.ok(!writes(fake).includes("access"));
});

test("dropping the only bound paywall warns that its folder stays in the shared source", async () => {
  const project = scaffold(["gone"]);
  writeSurface(project, "gone");
  const fake = await fakeApi(unchanged);
  await runPushPipeline(contextFor(fake.api), { promote: false, load: async () => frameworkFor(project) });

  fs.rmSync(path.join(project.superwallDir, "paywalls/gone"), { recursive: true });
  project.surfaces = [surfaceOf("fresh", "funnel")];
  fake.calls.length = 0;
  const { calls } = await removingStale(() =>
    runPushPipeline(
      { ...contextFor(fake.api), interactive: true },
      { promote: false, existing: true, load: sameBuild(project) },
    ),
  );

  assert.ok(!writes(fake).includes("access"));
  assert.ok(
    calls.some(
      (call) => call.method === "warn" && /removed folders stay in the app's shared source/.test(String(call.value)),
    ),
  );
  assert.ok(tracked(fake.bare).includes("paywalls/gone/config.ts"));
});

function withSandbox(project: FrameworkProject): FrameworkProject {
  const lock = readLock(project.superwallDir);
  lock.sandboxes = {
    "feat/pricing": {
      id: "sbx_1",
      projectId: "900",
      apps: { ios: "420" },
      keys: { ios: "pk_sandbox" },
      paywalls: { "plus-upgrade": { ios: { paywallId: "3080" } } },
      funnels: {},
    },
  };
  writeLock(project.superwallDir, lock);
  return project;
}

const onBranch = (branch: string | undefined) => async () => branch;

test("on a sandbox branch, publish pushes and promotes the sandbox's paywall and never production's", async () => {
  const project = withSandbox(scaffold());
  const production = readLock(project.superwallDir).paywalls;
  const fake = await fakeApi({ live: { body: { id: "3080" } } });

  await runPushPipeline(contextFor(fake.api), {
    promote: true,
    load: async () => frameworkFor(project),
    branch: onBranch("feat/pricing"),
  });

  assert.ok(fake.paths.includes("/v2/paywalls/3080/versions"));
  assert.ok(fake.paths.includes("/v2/paywalls/3080/promote"));
  assert.ok(!fake.paths.some((url) => url.includes("2080")), fake.paths.join("\n"));
  const lock = readLock(project.superwallDir);
  assert.deepEqual(lock.paywalls, production);
  assert.equal(lock.sandboxes?.["feat/pricing"]?.paywalls["plus-upgrade"]?.ios?.snapshot, "abcdef0123456789");
});

test("a surface new to the sandbox is created in the sandbox's app and bound only there", async () => {
  const project = withSandbox(scaffold(["plus-upgrade", "annual"]));
  const lock = readLock(project.superwallDir);
  delete lock.paywalls.annual;
  writeLock(project.superwallDir, lock);
  const fake = await fakeApi({ create: { body: { id: 3099 } } });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    ids: ["annual"],
    load: async () => frameworkFor(project),
    branch: onBranch("feat/pricing"),
  });

  assert.equal(JSON.parse(fake.bodies.create ?? "{}").application_id, "420");
  const after = readLock(project.superwallDir);
  assert.equal(after.paywalls.annual, undefined);
  assert.equal(after.sandboxes?.["feat/pricing"]?.paywalls.annual?.ios?.paywallId, "3099");
});

test("--sandbox picks a sandbox off its branch, and one superwall.lock lacks stops before anything is sent", async () => {
  const project = withSandbox(scaffold());
  const fake = await fakeApi({ live: { body: { id: "3080" } } });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    sandbox: "feat/pricing",
    load: async () => frameworkFor(project),
    branch: onBranch("main"),
  });
  assert.ok(fake.paths.includes("/v2/paywalls/3080/versions"));

  fake.calls.length = 0;
  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      sandbox: "gone",
      load: async () => frameworkFor(project),
      branch: onBranch("main"),
    }),
    /no sandbox "gone"/,
  );
  assert.deepEqual(fake.calls, []);
});

test("on a branch with no sandbox, push goes to production as before", async () => {
  const project = withSandbox(scaffold());
  const fake = await fakeApi();

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project),
    branch: onBranch("main"),
  });

  assert.ok(fake.paths.includes("/v2/paywalls/2080/versions"));
  assert.ok(!fake.paths.some((url) => url.includes("3080")));
});

const campaignFile = {
  id: "onboarding",
  definition: {
    placements: ["onboarding"],
    audiences: [{ id: "everyone", variants: [{ paywall: "plus-upgrade", percentage: 100 }] }],
  },
};

const withResources = (project: FrameworkProject, diagnostics: string[] = []): Partial<Framework> => ({
  loadResources: async () => ({ diagnostics, campaigns: [campaignFile] }),
});

test("push pushes the campaigns files declare into the branch's sandbox after the paywalls", async () => {
  const project = withSandbox(scaffold());
  const fake = await fakeApi({
    live: { body: { id: "3080" } },
    other: { body: { id: 500, audiences: [{ id: 601 }] } },
  });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project, withResources(project)),
    branch: onBranch("feat/pricing"),
  });

  const campaign = fake.paths.indexOf("/v2/campaigns");
  assert.ok(campaign > fake.paths.indexOf("/v2/paywalls/3080/versions"), fake.paths.join("\n"));
  assert.equal(JSON.parse(fake.bodies.other ?? "{}").application_id, "420");
  const lock = readLock(project.superwallDir);
  assert.equal(lock.sandboxes?.["feat/pricing"]?.campaigns?.onboarding?.ios?.id, "500");
  assert.equal(lock.campaigns, undefined);
});

test("a sandbox push never sends a request that names production's app or paywalls", async () => {
  const project = withSandbox(scaffold());
  const fake = await fakeApi({
    live: { body: { id: "3080" } },
    other: { body: { id: 500, audiences: [{ id: 601 }] } },
  });

  await runPushPipeline(contextFor(fake.api), {
    promote: true,
    load: async () => frameworkFor(project, withResources(project)),
    branch: onBranch("feat/pricing"),
  });

  const production = fake.paths.filter((url) => /application_id=42(&|$)/.test(url) || /\/paywalls\/2080(\/|$)/.test(url));
  assert.deepEqual(production, []);
  assert.ok(fake.paths.some((url) => url.includes("application_id=420")), fake.paths.join("\n"));
  for (const body of Object.values(fake.bodies)) assert.ok(!/"application_id":"?42"?[,}]/.test(body), body);
});

test("push with --id leaves products and campaigns alone", async () => {
  const project = withSandbox(scaffold());
  const fake = await fakeApi({ live: { body: { id: "3080" } } });

  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    ids: ["plus-upgrade"],
    load: async () => frameworkFor(project, withResources(project)),
    branch: onBranch("feat/pricing"),
  });

  assert.ok(!fake.paths.includes("/v2/campaigns"));
});

test("on production, campaigns are never written and the push says why", async () => {
  const project = scaffold();
  const calls: RendererCall[] = [];
  const fake = await fakeApi();

  useRenderer(recordingRenderer(calls));
  await runPushPipeline(contextFor(fake.api), {
    promote: false,
    load: async () => frameworkFor(project, withResources(project)),
  });

  assert.ok(!fake.paths.includes("/v2/campaigns"));
  assert.ok(calls.some((call) => call.method === "warn" && /pushed into a sandbox only/.test(String(call.value))));
});

test("a campaign file with problems stops a sandbox push before anything is sent", async () => {
  const project = withSandbox(scaffold());
  const fake = await fakeApi();

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () => frameworkFor(project, withResources(project, ["campaigns/onboarding/campaign.ts: percentages must add up to 100"])),
      branch: onBranch("feat/pricing"),
    }),
    /Fix these before pushing products and campaigns[\s\S]*percentages must add up to 100/,
  );
  assert.deepEqual(fake.calls, []);
});

test("a sandbox push whose source check fails sends no product to Superwall", async () => {
  const project = withSandbox(scaffold());
  const lock = readLock(project.superwallDir);
  if (lock.sandboxes?.["feat/pricing"]) lock.sandboxes["feat/pricing"].paywalls = {};
  writeLock(project.superwallDir, lock);
  const fd = fs.openSync(path.join(project.superwallDir, "dump.bin"), "w");
  fs.ftruncateSync(fd, 300 * 1024 * 1024);
  fs.closeSync(fd);
  const fake = await fakeApi();
  const product = {
    name: "pro",
    definition: { identifier: "pro_999_month", store: "app_store", entitlements: ["pro"] },
  };

  await assert.rejects(
    runPushPipeline(contextFor(fake.api), {
      promote: false,
      load: async () =>
        frameworkFor(project, { loadResources: async () => ({ diagnostics: [], products: [product] }) } as Partial<Framework>),
      branch: onBranch("feat/pricing"),
    }),
    /over the 250 MB limit/,
  );
  assert.ok(!fake.calls.includes("products"), fake.paths.join("\n"));
});
