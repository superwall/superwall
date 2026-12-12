import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { readLock, writeBinding, writeSandbox } from "@/core/paywalls/project/lock";
import { runImport } from "@/core/paywalls/import";
import {
  campaignSource,
  convertCampaign,
  convertProduct,
  ImportError,
  importResources,
  literal,
  productSource,
  slugOf,
} from "@/core/paywalls/resources/import";
import type { CampaignDefinitionShape } from "@/core/paywalls/project/framework";
import { routedApi } from "../../../helpers/routed-api";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const BRANCH = "feat/pricing";

function sandboxDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-import-"));
  dirs.push(dir);
  writeSandbox(dir, BRANCH, { id: "sbx_1", projectId: "900", apps: { ios: "420" }, keys: {}, paywalls: {}, funnels: {} });
  return dir;
}

const bindPaywall = (dir: string, surface: string, paywallId: string) =>
  writeBinding(dir, "paywall", surface, "ios", { paywallId }, BRANCH);

const LIVE = {
  id: 31,
  description: "Onboarding",
  notes: "Q4 test",
  archived: false,
  placements: [
    { id: 1, event_name: "onboarding_start", enabled: true },
    { id: 2, event_name: "legacy", enabled: false },
  ],
  audiences: [
    {
      id: 71,
      description: "Free users",
      enabled: true,
      rule_conditions: { operator: "and", conditions: [] },
      variant_optimization: "none",
      frequency_limit: { occurrences: 3, interval: { type: "infinity" } },
      variants: [
        { id: 1, type: "treatment", percentage: 50, paywall: "900" },
        { id: 2, type: "treatment", percentage: 40, paywall: { id: 901 } },
        { id: 3, type: "holdout", percentage: 10, paywall: null },
      ],
    },
    { id: 72, description: "", enabled: false, variant_optimization: "ucb1_bandit", variants: [{ id: 4, type: "holdout", percentage: 100 }] },
  ],
};

const lockOf = (dir: string) => readLock(dir);

test("slugs and literals follow the file conventions", () => {
  assert.equal(slugOf("Free Users!", "x"), "free-users");
  assert.equal(slugOf("!!!", "audience-1"), "audience-1");
  assert.equal(literal({ a: 1, "b-c": [true, null, "x"], skip: undefined, e: [], o: {} }), '{\n  a: 1,\n  "b-c": [\n    true,\n    null,\n    "x",\n  ],\n  e: [],\n  o: {},\n}');
});

test("a live campaign becomes a definition whose paywalls are the local directories", () => {
  const dir = sandboxDir();
  bindPaywall(dir, "plus", "900");
  bindPaywall(dir, "pro", "901");
  const target = { ...lockOf(dir), ...(lockOf(dir).sandboxes?.[BRANCH] as object) } as ReturnType<typeof lockOf>;
  const converted = convertCampaign(LIVE, target, "ios");
  assert.deepEqual(converted.audiences, { "free-users": "71", "audience-2": "72" });
  assert.deepEqual(converted.definition, {
    name: "Onboarding",
    notes: "Q4 test",
    placements: ["onboarding_start", { event: "legacy", enabled: false }],
    audiences: [
      {
        id: "free-users",
        name: "Free users",
        rule: { operator: "and", conditions: [] },
        frequencyLimit: 3,
        variants: [
          { paywall: "plus", percentage: 50 },
          { paywall: "pro", percentage: 40 },
          { holdout: true, percentage: 10 },
        ],
      },
      { id: "audience-2", name: "", enabled: false, optimization: "ucb1_bandit", variants: [{ holdout: true, percentage: 100 }] },
    ],
  });
  const source = campaignSource(converted.definition as CampaignDefinitionShape);
  assert.match(source, /^import \{ defineCampaign \} from "superwall\/config";\n\nexport default defineCampaign\(\{/);
  const body = source.slice(source.indexOf("({") + 1, source.lastIndexOf(");"));
  assert.deepEqual(new Function(`return ${body}`)(), converted.definition);
});

test("a campaign a file cannot hold is refused with the reason", () => {
  const target = { apps: {}, paywalls: {}, funnels: {} } as never;
  assert.match(convertCampaign({ description: "x", placements: [], audiences: [] }, target, "ios").reason ?? "", /no placement/);
  const unbound = convertCampaign(LIVE, target, "ios");
  assert.match(unbound.reason ?? "", /no paywall or funnel in superwall.lock is bound to on ios/);
  const expression = convertCampaign(
    { description: "x", audiences: [{ id: 1, description: "Legacy", expression: "a == b", variants: [] }] },
    target,
    "ios",
  );
  assert.match(expression.reason ?? "", /outside rule_conditions/);
  const window = convertCampaign(
    { audiences: [{ id: 1, frequency_limit: { occurrences: 1, interval: { type: "minutes" } }, variants: [] }] },
    target,
    "ios",
  );
  assert.match(window.reason ?? "", /time window/);
  assert.match(convertCampaign({ audiences: [{ description: "x" }] }, target, "ios").reason ?? "", /no id/);
  assert.match(
    convertCampaign({ audiences: [{ id: 1, variants: [{ type: "holdout" }] }] }, target, "ios").reason ?? "",
    /no percentage/,
  );
});

test("a live product becomes a definition, or says why it cannot", () => {
  const name = (entry: unknown) => (entry === 1 ? "pro" : undefined);
  assert.deepEqual(
    convertProduct(
      {
        identifier: "pro_year",
        store: "APP_STORE",
        name: "Pro yearly",
        price: { amount: 4999, currency: "USD" },
        subscription: { period: "year", period_count: 2, trial_period_days: 7 },
        entitlements: [1],
      },
      name,
    ).definition,
    {
      identifier: "pro_year",
      store: "app_store",
      name: "Pro yearly",
      price: { amount: 4999, currency: "USD" },
      subscription: { period: "year", periodCount: 2, trialDays: 7 },
      entitlements: ["pro"],
    },
  );
  assert.match(convertProduct({ store: "stripe" }, name).reason ?? "", /no identifier/);
  assert.match(convertProduct({ identifier: "a", store: "paddle" }, name).reason ?? "", /store "paddle"/);
  assert.match(convertProduct({ identifier: "a", store: "stripe", entitlements: [9] }, name).reason ?? "", /entitlements/);
  assert.match(
    convertProduct({ identifier: "a", store: "stripe", subscription: { period: "decade" } }, name).reason ?? "",
    /billing period/,
  );
  const plain = convertProduct({ identifier: "a", store: "custom", name: "a", entitlements: [] }, name).definition;
  assert.deepEqual(plain, { identifier: "a", store: "custom", entitlements: [] });
  assert.match(productSource(plain as never), /defineProduct\(\{/);
});

const campaignRoutes = (extra: Record<string, never | object> = {}) => ({
  "GET /v2/entitlements?project_id=900": { data: [{ id: 1, identifier: "pro" }, { id: 2, identifier: "extra" }] },
  "GET /v2/products?project_id=900": {
    data: [
      { id: 5, identifier: "pro_999_month", store: "app_store", entitlements: [{ identifier: "pro" }] },
      { id: 6, identifier: "Pro 999 Month", store: "app_store", entitlements: [2] },
      { id: 7, identifier: "weird", store: "paddle", entitlements: [] },
      { identifier: "no-id", store: "stripe", entitlements: [] },
    ],
  },
  "GET /v2/campaigns?application_id=420": { data: [{ id: 31, description: "Onboarding" }, { id: 32, description: "Old", archived: true }] },
  "GET /v2/campaigns/31": LIVE,
  ...extra,
});

test("import writes files, tracks them in the sandbox, and never overwrites", async () => {
  const dir = sandboxDir();
  bindPaywall(dir, "plus", "900");
  bindPaywall(dir, "pro", "901");
  const { api } = routedApi(campaignRoutes());
  const report = await importResources(api, { superwallDir: dir, sandbox: BRANCH, projectId: "900" });

  assert.deepEqual(report.imported.map((entry) => entry.file), [
    "products/pro-999-month.ts",
    "products/pro-999-month-2.ts",
    "campaigns/onboarding/campaign.ts",
  ]);
  assert.deepEqual(report.skipped.map((entry) => `${entry.id}: ${entry.reason}`), [
    'weird: its store "paddle" is not one a file can name',
    "no-id: Superwall sent it with no id",
    "Old: it is archived",
  ]);
  const sandbox = lockOf(dir).sandboxes?.[BRANCH];
  assert.deepEqual(sandbox?.products, { "pro-999-month": { id: "5" }, "pro-999-month-2": { id: "6" } });
  assert.deepEqual(sandbox?.campaigns?.onboarding, { ios: { id: "31", audiences: { "free-users": "71", "audience-2": "72" } } });
  assert.match(fs.readFileSync(path.join(dir, "campaigns/onboarding/campaign.ts"), "utf8"), /defineCampaign/);

  const again = await importResources(routedApi(campaignRoutes()).api, { superwallDir: dir, sandbox: BRANCH, projectId: "900" });
  assert.deepEqual(again.imported, []);
  assert.ok(again.skipped.some((entry) => /already managed as campaigns\/onboarding\/campaign.ts/.test(entry.reason)));
  assert.ok(again.skipped.some((entry) => /already managed as products\/pro-999-month.ts/.test(entry.reason)));
});

test("a file already on disk but not in the lock is left alone", async () => {
  const dir = sandboxDir();
  bindPaywall(dir, "plus", "900");
  bindPaywall(dir, "pro", "901");
  fs.mkdirSync(path.join(dir, "products"), { recursive: true });
  fs.writeFileSync(path.join(dir, "products/pro-999-month.ts"), "mine");
  fs.mkdirSync(path.join(dir, "campaigns/onboarding"), { recursive: true });
  fs.writeFileSync(path.join(dir, "campaigns/onboarding/campaign.ts"), "mine");
  const report = await importResources(routedApi(campaignRoutes()).api, { superwallDir: dir, sandbox: BRANCH, projectId: "900" });
  assert.equal(fs.readFileSync(path.join(dir, "products/pro-999-month.ts"), "utf8"), "mine");
  assert.equal(fs.readFileSync(path.join(dir, "campaigns/onboarding/campaign.ts"), "utf8"), "mine");
  assert.ok(report.skipped.some((entry) => /campaigns\/onboarding\/campaign.ts already exists/.test(entry.reason)));
  assert.ok(report.skipped.some((entry) => /products\/pro-999-month.ts already exists/.test(entry.reason)));
  assert.equal(lockOf(dir).sandboxes?.[BRANCH]?.campaigns, undefined);
});

test("one product or campaign can be taken by id, and an unknown one is an error", async () => {
  const dir = sandboxDir();
  bindPaywall(dir, "plus", "900");
  bindPaywall(dir, "pro", "901");
  const only = await importResources(routedApi(campaignRoutes()).api, { superwallDir: dir, sandbox: BRANCH, projectId: "900", kind: "campaign", id: "31" });
  assert.deepEqual(only.imported.map((entry) => entry.id), ["onboarding"]);
  const product = await importResources(routedApi(campaignRoutes()).api, { superwallDir: dir, sandbox: BRANCH, projectId: "900", kind: "product", id: "pro_999_month" });
  assert.deepEqual(product.imported.map((entry) => entry.id), ["pro-999-month"]);
  await assert.rejects(
    importResources(routedApi(campaignRoutes()).api, { superwallDir: dir, sandbox: BRANCH, projectId: "900", kind: "campaign", id: "nope" }),
    ImportError,
  );
});

test("a campaign on two platforms with the same shape is one file bound twice", async () => {
  const dir = sandboxDir();
  writeSandbox(dir, BRANCH, { id: "sbx_1", projectId: "900", apps: { ios: "420", android: "421" }, keys: {}, paywalls: {}, funnels: {} });
  const simple = { id: 31, description: "Simple", audiences: [{ id: 71, description: "All", variants: [{ type: "holdout", percentage: 100 }] }], placements: [{ event_name: "go" }] };
  const { api } = routedApi({
    "GET /v2/entitlements?project_id=900": { data: [] },
    "GET /v2/products?project_id=900": { data: [] },
    "GET /v2/campaigns?application_id=420": { data: [{ id: 31, description: "Simple" }] },
    "GET /v2/campaigns?application_id=421": { data: [{ id: 41, description: "Simple" }] },
    "GET /v2/campaigns/31": simple,
    "GET /v2/campaigns/41": { ...simple, id: 41, audiences: [{ ...simple.audiences[0], id: 81 }] },
  });
  const report = await importResources(api, { superwallDir: dir, sandbox: BRANCH, projectId: "900" });
  assert.deepEqual(report.imported, [{ kind: "campaign", id: "simple", file: "campaigns/simple/campaign.ts", platforms: ["ios", "android"] }]);
  assert.deepEqual(lockOf(dir).sandboxes?.[BRANCH]?.campaigns?.simple, {
    ios: { id: "31", audiences: { all: "71" } },
    android: { id: "41", audiences: { all: "81" } },
  });
});

test("an id with no kind, a bad kind, and an unbound project are refused before any call", async () => {
  const { api, sent } = routedApi({});
  const ctx = { api, json: true, output: { data: () => {} }, ui: {} } as never;
  const seams = { superwallDir: async () => sandboxDir(), branch: async () => undefined };
  await assert.rejects(runImport(ctx, { id: "5" }, seams), /Name what to import/);
  await assert.rejects(runImport(ctx, { kind: "paywall" }, seams), /campaign" or "product/);
  await assert.rejects(runImport(ctx, {}, seams), /isn't bound to an app/);
  assert.deepEqual(sent, []);
});

test("production is imported when no sandbox is current, and the lock's top level tracks it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-import-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "superwall.lock"), JSON.stringify({ version: 1, apps: { ios: "101" }, paywalls: {}, funnels: {} }));
  const { api } = routedApi({
    "GET /v2/projects": { data: [{ id: 7, name: "Acme", applications: [{ id: 101, platform: "ios" }] }] },
    "GET /v2/entitlements?project_id=7": { data: [] },
    "GET /v2/products?project_id=7": { data: [{ id: 5, identifier: "p", store: "custom", entitlements: [] }] },
    "GET /v2/campaigns?application_id=101": { data: [] },
  });
  const lines: string[] = [];
  const ctx = {
    api,
    json: false,
    output: { data: () => {} },
    ui: { success: (l: string) => lines.push(l), warn: (l: string) => lines.push(l), info: (l: string) => lines.push(l) },
  } as never;
  await runImport(ctx, {}, { superwallDir: async () => dir, branch: async () => undefined });
  assert.equal(lockOf(dir).products?.p?.id, "5");
  assert.match(lines.join("\n"), /Wrote products\/p.ts/);
  assert.match(lines.join("\n"), /track production/);

  const second = routedApi({
    "GET /v2/projects": { data: [{ id: 7, name: "Acme", applications: [{ id: 101, platform: "ios" }] }] },
    "GET /v2/entitlements?project_id=7": { data: [] },
    "GET /v2/products?project_id=7": { data: [] },
    "GET /v2/campaigns?application_id=101": { data: [] },
  });
  lines.length = 0;
  await runImport({ ...(ctx as object), api: second.api } as never, {}, { superwallDir: async () => dir, branch: async () => undefined });
  assert.match(lines.join("\n"), /Nothing new to import from production/);
});
