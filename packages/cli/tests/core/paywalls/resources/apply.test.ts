import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { ApiError } from "@/core/api/client";
import { readLock, writeSandbox } from "@/core/paywalls/project/lock";
import { pushCampaigns, pushProducts } from "@/core/paywalls/resources/apply";
import type { CampaignDefinitionShape, ProductDefinitionShape } from "@/core/paywalls/project/framework";
import { routedApi, type Sent } from "../../../helpers/routed-api";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const BRANCH = "feat/pricing";

function sandboxDir(paywalls: Record<string, Record<string, { paywallId: string }>> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-resources-"));
  dirs.push(dir);
  writeSandbox(dir, BRANCH, {
    id: "sbx_1",
    projectId: "900",
    apps: { ios: "420", android: "421" },
    keys: {},
    paywalls,
    funnels: {},
  });
  return dir;
}

const PRO: ProductDefinitionShape = {
  identifier: "pro_999_month",
  store: "app_store",
  name: "Pro monthly",
  price: { amount: 999, currency: "USD" },
  subscription: { period: "month", trialDays: 7 },
  entitlements: ["pro", "extra"],
};

const productsOf = (dir: string) => readLock(dir).sandboxes?.[BRANCH]?.products;
const writes = (sent: Sent[]) => sent.filter((call) => call.method !== "GET");

test("a product is created with its entitlements, the missing ones made first, and recorded in the sandbox", async () => {
  const dir = sandboxDir();
  const { api, sent } = routedApi({
    "GET /v2/products?project_id=900": { data: [] },
    "GET /v2/entitlements?project_id=900": { data: [{ id: 1, identifier: "pro" }] },
    "POST /v2/entitlements": { id: 2 },
    "POST /v2/products": { id: 77 },
  });
  const said: string[] = [];

  await pushProducts(api, { superwallDir: dir, sandbox: BRANCH, projectId: "900", products: [{ name: "pro", definition: PRO }] }, (line) => said.push(line));

  assert.deepEqual(writes(sent), [
    { method: "POST", path: "/v2/entitlements", body: { project_id: "900", identifier: "extra" } },
    {
      method: "POST",
      path: "/v2/products",
      body: {
        project_id: "900",
        store: "app_store",
        identifier: "pro_999_month",
        name: "Pro monthly",
        price: { amount: 999, currency: "USD" },
        subscription: { period: "month", period_count: 1, trial_period_days: 7 },
        entitlements: ["1", "2"],
      },
    },
  ]);
  assert.equal(productsOf(dir)?.pro?.id, "77");
  assert.deepEqual(said, ["products/pro created"]);
  assert.equal(readLock(dir).products, undefined);
});

test("pushing the same product again sends nothing, and a changed one is patched in place", async () => {
  const dir = sandboxDir();
  const routes = {
    "GET /v2/products?project_id=900": { data: [] },
    "GET /v2/entitlements?project_id=900": { data: [{ id: 1, identifier: "pro" }, { id: 2, identifier: "extra" }] },
    "POST /v2/products": { id: 77 },
    "PATCH /v2/products/77": { id: 77 },
  };
  const first = routedApi(routes);
  const input = (definition: ProductDefinitionShape) => ({
    superwallDir: dir,
    sandbox: BRANCH,
    projectId: "900",
    products: [{ name: "pro", definition }],
  });
  await pushProducts(first.api, input(PRO), () => {});

  const same = routedApi(routes);
  const said: string[] = [];
  await pushProducts(same.api, input(PRO), (line) => said.push(line));
  assert.deepEqual(writes(same.sent), []);
  assert.deepEqual(said, ["products/pro unchanged"]);

  const changed = routedApi(routes);
  const { price: _price, subscription: _subscription, ...oneTime } = PRO;
  await pushProducts(changed.api, input({ ...oneTime, store: "stripe", identifier: "test:price_1" }), () => {});
  const patch = writes(changed.sent)[0];
  assert.equal(patch?.method, "PATCH");
  assert.equal(patch?.path, "/v2/products/77");
  const body = patch?.body as Record<string, unknown>;
  assert.equal(body.price, null);
  assert.equal(body.subscription, null);
  assert.equal("store" in body, false);
  assert.equal(body.identifier, "test:price_1");
});

test("a product deleted on Superwall is created again", async () => {
  const dir = sandboxDir();
  const missing = new ApiError("gone", 404);
  const { api, sent } = routedApi({
    "GET /v2/products?project_id=900": { data: [] },
    "GET /v2/entitlements?project_id=900": { data: [{ id: 1, identifier: "pro" }, { id: 2, identifier: "extra" }] },
    "POST /v2/products": { id: 78 },
    "PATCH /v2/products/77": missing,
  });
  const { writeProductState } = await import("@/core/paywalls/project/lock");
  writeProductState(dir, "pro", { id: "77", digest: "stale" }, BRANCH);

  await pushProducts(api, { superwallDir: dir, sandbox: BRANCH, projectId: "900", products: [{ name: "pro", definition: PRO }] }, () => {});

  assert.deepEqual(writes(sent).map((call) => `${call.method} ${call.path}`), ["PATCH /v2/products/77", "POST /v2/products"]);
  assert.equal(productsOf(dir)?.pro?.id, "78");
});

test("a product Superwall answers without an id is a hard failure", async () => {
  const dir = sandboxDir();
  const { api } = routedApi({ "GET /v2/products?project_id=900": { data: [] }, "POST /v2/products": {} });
  await assert.rejects(
    pushProducts(api, { superwallDir: dir, sandbox: BRANCH, projectId: "900", products: [{ name: "pro", definition: { ...PRO, entitlements: [] } }] }, () => {}),
    /sent no id/,
  );
});

const CAMPAIGN: CampaignDefinitionShape = {
  name: "Onboarding",
  notes: "test",
  placements: ["onboarding", { event: "settings", enabled: false }],
  audiences: [
    {
      id: "new-users",
      rule: { operator: "and", conditions: [] },
      frequencyLimit: 3,
      variants: [
        { paywall: "plus", percentage: 50 },
        { paywall: "annual", percentage: 40 },
        { holdout: true, percentage: 10 },
      ],
    },
    { id: "everyone", enabled: false, optimization: "ucb1_bandit", variants: [{ paywall: "plus", percentage: 100 }] },
  ],
};

const BOUND = {
  plus: { ios: { paywallId: "3001" }, android: { paywallId: "3101" } },
  annual: { ios: { paywallId: "3002" } },
};

const CREATED = { id: 500, audiences: [{ id: 601 }, { id: 602 }] };

test("a campaign is created per platform with every paywall bound there, audiences ids recorded", async () => {
  const dir = sandboxDir(BOUND);
  const { api, sent } = routedApi({
    "GET /v2/campaigns?application_id=420": { data: [] },
    "GET /v2/campaigns?application_id=421": { data: [] },
    "POST /v2/campaigns": CREATED,
    "PATCH /v2/campaigns/500/audiences/601": {},
  });
  const said: string[] = [];

  await pushCampaigns(api, { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps: { ios: "420", android: "421" }, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] }, (line) => said.push(line));

  assert.deepEqual(writes(sent).map((call) => `${call.method} ${call.path}`), [
    "POST /v2/campaigns",
    "PATCH /v2/campaigns/500/audiences/601",
  ]);
  const create = writes(sent)[0]?.body as Record<string, unknown>;
  assert.equal(create.application_id, "420");
  assert.equal(create.description, "Onboarding");
  assert.deepEqual(create.placements, [
    { event_name: "onboarding", enabled: true },
    { event_name: "settings", enabled: false },
  ]);
  const audiences = create.audiences as Record<string, unknown>[];
  assert.deepEqual(audiences[0]?.variants, [
    { type: "treatment", paywall: "3001", percentage: 50 },
    { type: "treatment", paywall: "3002", percentage: 40 },
    { type: "holdout", paywall: null, percentage: 10 },
  ]);
  assert.equal("rule_conditions" in (audiences[1] ?? {}), false);
  assert.equal(audiences[1]?.enabled, false);
  assert.equal(audiences[1]?.variant_optimization, "ucb1_bandit");
  assert.deepEqual(writes(sent)[1]?.body, { frequency_limit: { occurrences: 3, interval: { type: "infinity" } } });
  const state = readLock(dir).sandboxes?.[BRANCH]?.campaigns?.onboarding;
  assert.deepEqual(state?.ios?.audiences, { "new-users": "601", everyone: "602" });
  assert.equal(state?.ios?.id, "500");
  assert.deepEqual(said, [
    "campaigns/onboarding created on ios",
    "campaigns/onboarding skipped on android: annual not pushed there",
  ]);
  assert.equal(state?.android, undefined);
});

test("a campaign nothing changed in sends no write, and one whose paywall was rebound is updated", async () => {
  const dir = sandboxDir(BOUND);
  const apps = { ios: "420" };
  const input = { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] };
  await pushCampaigns(routedApi({ "GET /v2/campaigns?application_id=420": { data: [] }, "GET /v2/campaigns?application_id=421": { data: [] }, "POST /v2/campaigns": CREATED, "PATCH /v2/campaigns/500/audiences/601": {} }).api, input, () => {});

  const same = routedApi({});
  const said: string[] = [];
  await pushCampaigns(same.api, input, (line) => said.push(line));
  assert.deepEqual(same.sent, []);
  assert.deepEqual(said, ["campaigns/onboarding unchanged on ios"]);

  const lock = readLock(dir);
  const target = lock.sandboxes?.[BRANCH];
  assert.ok(target);
  const { writeBinding } = await import("@/core/paywalls/project/lock");
  writeBinding(dir, "paywall", "annual", "ios", { paywallId: "3999" }, BRANCH);
  const updated = routedApi({
    "GET /v2/campaigns?application_id=420": { data: [] },
    "GET /v2/campaigns?application_id=421": { data: [] },
    "GET /v2/campaigns/500": {
      placements: [
        { id: 1, event_name: "onboarding", enabled: true },
        { id: 2, event_name: "settings", enabled: true },
        { id: 3, event_name: "stale", enabled: true },
      ],
      audiences: [{ id: 601 }, { id: 602 }, { id: 603 }],
    },
    "PATCH /v2/campaigns/500": {},
    "PATCH /v2/campaigns/500/placements/2": {},
    "DELETE /v2/campaigns/500/placements/3": {},
    "PATCH /v2/campaigns/500/audiences/601": {},
    "PATCH /v2/campaigns/500/audiences/602": {},
    "PUT /v2/campaigns/500/audiences/order": {},
  });
  await pushCampaigns(updated.api, input, () => {});
  assert.deepEqual(updated.sent.map((call) => `${call.method} ${call.path}`), [
    "GET /v2/campaigns/500",
    "PATCH /v2/campaigns/500",
    "PATCH /v2/campaigns/500/placements/2",
    "DELETE /v2/campaigns/500/placements/3",
    "PATCH /v2/campaigns/500/audiences/601",
    "PATCH /v2/campaigns/500/audiences/602",
    "PUT /v2/campaigns/500/audiences/order",
  ]);
  const first = updated.sent[4]?.body as Record<string, unknown>;
  assert.deepEqual((first.variants as { paywall: string | null }[]).map((variant) => variant.paywall), ["3001", "3999", null]);
  assert.deepEqual(first.frequency_limit, { occurrences: 3, interval: { type: "infinity" } });
  assert.deepEqual((updated.sent[5]?.body as Record<string, unknown>).frequency_limit, null);
  assert.deepEqual(updated.sent[6]?.body, { audience_ids: ["601", "602"] });
});

test("an edit adds a new audience, drops a removed one the files owned, and a campaign deleted remotely is created again", async () => {
  const dir = sandboxDir(BOUND);
  const apps = { ios: "420" };
  const full = { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] };
  await pushCampaigns(routedApi({ "GET /v2/campaigns?application_id=420": { data: [] }, "GET /v2/campaigns?application_id=421": { data: [] }, "POST /v2/campaigns": CREATED, "PATCH /v2/campaigns/500/audiences/601": {} }).api, full, () => {});

  const [first, second] = CAMPAIGN.audiences;
  assert.ok(first && second);
  const edited: CampaignDefinitionShape = {
    ...CAMPAIGN,
    audiences: [{ id: "late", variants: [{ holdout: true, percentage: 100 }], frequencyLimit: 1 }, first],
  };
  const routed = routedApi({
    "GET /v2/campaigns?application_id=420": { data: [] },
    "GET /v2/campaigns?application_id=421": { data: [] },
    "GET /v2/campaigns/500": { placements: [{ id: 1, event_name: "onboarding", enabled: true }, { id: 2, event_name: "settings", enabled: false }], audiences: [{ id: 601 }, { id: 602 }] },
    "PATCH /v2/campaigns/500": {},
    "POST /v2/campaigns/500/audiences": { id: 604 },
    "PATCH /v2/campaigns/500/audiences/604": {},
    "PATCH /v2/campaigns/500/audiences/601": {},
    "DELETE /v2/campaigns/500/audiences/602": {},
    "PUT /v2/campaigns/500/audiences/order": {},
  });
  await pushCampaigns(routed.api, { ...full, campaigns: [{ id: "onboarding", definition: edited }] }, () => {});
  assert.deepEqual(writes(routed.sent).map((call) => `${call.method} ${call.path}`), [
    "PATCH /v2/campaigns/500",
    "POST /v2/campaigns/500/audiences",
    "PATCH /v2/campaigns/500/audiences/604",
    "PATCH /v2/campaigns/500/audiences/601",
    "DELETE /v2/campaigns/500/audiences/602",
    "PUT /v2/campaigns/500/audiences/order",
  ]);
  assert.deepEqual(routed.sent.at(-1)?.body, { audience_ids: ["604", "601"] });
  assert.deepEqual(readLock(dir).sandboxes?.[BRANCH]?.campaigns?.onboarding?.ios?.audiences, { late: "604", "new-users": "601" });

  const gone = routedApi({
    "GET /v2/campaigns?application_id=420": { data: [] },
    "GET /v2/campaigns?application_id=421": { data: [] },
    "GET /v2/campaigns/500": new ApiError("gone", 404),
    "POST /v2/campaigns": { id: 700, audiences: [{ id: 801 }, { id: 802 }] },
    "PATCH /v2/campaigns/700/audiences/801": {},
  });
  await pushCampaigns(gone.api, { ...full, campaigns: [{ id: "onboarding", definition: { ...CAMPAIGN, notes: "again" } }] }, () => {});
  assert.equal(readLock(dir).sandboxes?.[BRANCH]?.campaigns?.onboarding?.ios?.id, "700");
});

test("a campaign no platform can show is reported, not pushed, and a created campaign without audiences is refused", async () => {
  const dir = sandboxDir({});
  const said: string[] = [];
  const none = routedApi({});
  await pushCampaigns(none.api, { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps: { ios: "420" }, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] }, (line) => said.push(line));
  assert.deepEqual(none.sent, []);
  assert.deepEqual(said.at(-1), "campaigns/onboarding was not pushed: no platform has all the paywalls it shows");

  const bound = sandboxDir(BOUND);
  const odd = routedApi({ "GET /v2/campaigns?application_id=420": { data: [] }, "GET /v2/campaigns?application_id=421": { data: [] }, "POST /v2/campaigns": { id: 9, audiences: [] } });
  await assert.rejects(
    pushCampaigns(odd.api, { superwallDir: bound, sandbox: BRANCH, projectId: "70", apps: { ios: "420" }, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] }, () => {}),
    /did not answer with its audiences/,
  );
});

test("a fresh sandbox adopts the product its copy already holds instead of creating a duplicate", async () => {
  const dir = sandboxDir();
  const { api, sent } = routedApi({
    "GET /v2/products?project_id=900": { data: [{ id: 31, identifier: "pro_999_month", store: "APP_STORE" }] },
    "GET /v2/entitlements?project_id=900": { data: [{ id: 1, identifier: "pro" }, { id: 2, identifier: "extra" }] },
    "PATCH /v2/products/31": { id: 31 },
  });
  await pushProducts(api, { superwallDir: dir, sandbox: BRANCH, projectId: "900", products: [{ name: "pro", definition: PRO }] }, () => {});
  assert.deepEqual(writes(sent).map((call) => `${call.method} ${call.path}`), ["PATCH /v2/products/31"]);
  assert.equal(productsOf(dir)?.pro?.id, "31");
});

test("a live product with the same identifier in another store is not adopted", async () => {
  const dir = sandboxDir();
  const { api, sent } = routedApi({
    "GET /v2/products?project_id=900": { data: [{ id: 31, identifier: "pro_999_month", store: "play_store" }] },
    "GET /v2/entitlements?project_id=900": { data: [{ id: 1, identifier: "pro" }, { id: 2, identifier: "extra" }] },
    "POST /v2/products": { id: 77 },
  });
  await pushProducts(api, { superwallDir: dir, sandbox: BRANCH, projectId: "900", products: [{ name: "pro", definition: PRO }] }, () => {});
  assert.deepEqual(writes(sent).map((call) => `${call.method} ${call.path}`), ["POST /v2/products"]);
});

test("a fresh sandbox adopts the campaign its copy already holds, rather than creating a second one", async () => {
  const dir = sandboxDir(BOUND);
  const { api, sent } = routedApi({
    "GET /v2/campaigns?application_id=420": { data: [{ id: 700, description: "Onboarding" }] },
    "GET /v2/campaigns/700": {
      id: 700,
      placements: [{ id: 1, event_name: "onboarding", enabled: true }, { id: 2, event_name: "settings", enabled: false }],
      audiences: [{ id: 801, description: "Everyone" }, { id: 802, description: "New-users" }, { id: 803, description: "Stale" }],
    },
    "PATCH /v2/campaigns/700": {},
    "PATCH /v2/campaigns/700/audiences/801": {},
    "PATCH /v2/campaigns/700/audiences/802": {},
    "DELETE /v2/campaigns/700/audiences/803": {},
    "PUT /v2/campaigns/700/audiences/order": {},
  });
  await pushCampaigns(api, { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps: { ios: "420" }, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] }, () => {});
  const calls = writes(sent).map((call) => `${call.method} ${call.path}`);
  assert.ok(!calls.includes("POST /v2/campaigns"));
  assert.ok(calls.includes("DELETE /v2/campaigns/700/audiences/803"));
  assert.ok(calls.includes("PATCH /v2/campaigns/700/audiences/801"));
  const audiences = readLock(dir).sandboxes?.[BRANCH]?.campaigns?.onboarding?.ios?.audiences;
  assert.equal(audiences?.["new-users"], "802");
  assert.equal(audiences?.everyone, "801");
  assert.equal(readLock(dir).sandboxes?.[BRANCH]?.campaigns?.onboarding?.ios?.id, "700");
});

test("two campaign files never adopt the same live campaign", async () => {
  const dir = sandboxDir(BOUND);
  const second: CampaignDefinitionShape = { ...CAMPAIGN, name: "Upsell", placements: ["onboarding"] };
  const { api, sent } = routedApi({
    "GET /v2/campaigns?application_id=420": { data: [{ id: 700, description: "Onboarding" }] },
    "GET /v2/campaigns/700": {
      id: 700,
      placements: [{ id: 1, event_name: "onboarding", enabled: true }, { id: 2, event_name: "settings", enabled: false }],
      audiences: [{ id: 801, description: "New-users" }, { id: 802, description: "Everyone" }],
    },
    "PATCH /v2/campaigns/700": {},
    "PATCH /v2/campaigns/700/audiences/801": {},
    "PATCH /v2/campaigns/700/audiences/802": {},
    "PUT /v2/campaigns/700/audiences/order": {},
    "POST /v2/campaigns": CREATED,
    "PATCH /v2/campaigns/500/audiences/601": {},
  });
  await pushCampaigns(
    api,
    { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps: { ios: "420" }, campaigns: [{ id: "onboarding", definition: CAMPAIGN }, { id: "upsell", definition: second }] },
    () => {},
  );
  const state = readLock(dir).sandboxes?.[BRANCH]?.campaigns;
  assert.equal(state?.onboarding?.ios?.id, "700");
  assert.equal(state?.upsell?.ios?.id, "500");
  assert.ok(writes(sent).some((call) => call.method === "POST" && call.path === "/v2/campaigns"));
});

test("adopting a campaign keeps live audiences that have no description, pairing them in order instead of deleting them", async () => {
  const dir = sandboxDir(BOUND);
  const { api, sent } = routedApi({
    "GET /v2/campaigns?application_id=420": { data: [{ id: 700, description: "Onboarding" }] },
    "GET /v2/campaigns/700": {
      id: 700,
      placements: [{ id: 1, event_name: "onboarding", enabled: true }, { id: 2, event_name: "settings", enabled: false }],
      audiences: [{ id: 801, description: "New-users" }, { id: 802, description: null }],
    },
    "PATCH /v2/campaigns/700": {},
    "PATCH /v2/campaigns/700/audiences/801": {},
    "PATCH /v2/campaigns/700/audiences/802": {},
    "PUT /v2/campaigns/700/audiences/order": {},
  });
  await pushCampaigns(api, { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps: { ios: "420" }, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] }, () => {});
  const calls = writes(sent).map((call) => `${call.method} ${call.path}`);
  assert.ok(calls.includes("PATCH /v2/campaigns/700/audiences/802"));
  assert.ok(!calls.some((call) => call.startsWith("DELETE")));
  assert.ok(!calls.some((call) => call === "POST /v2/campaigns/700/audiences"));
  const audiences = readLock(dir).sandboxes?.[BRANCH]?.campaigns?.onboarding?.ios?.audiences;
  assert.equal(audiences?.everyone, "802");
  assert.equal(audiences?.["new-users"], "801");
});

test("a campaign whose name matches exactly is adopted over one that only shares a placement", async () => {
  const dir = sandboxDir(BOUND);
  const { api } = routedApi({
    "GET /v2/campaigns?application_id=420": {
      data: [{ id: 600, description: "Other" }, { id: 700, description: "Onboarding" }],
    },
    "GET /v2/campaigns/600": { id: 600, placements: [{ id: 3, event_name: "onboarding", enabled: true }], audiences: [] },
    "GET /v2/campaigns/700": {
      id: 700,
      placements: [{ id: 1, event_name: "unrelated", enabled: true }],
      audiences: [{ id: 801, description: "Everyone" }, { id: 802, description: "New-users" }],
    },
    "PATCH /v2/campaigns/700": {},
    "PATCH /v2/campaigns/700/audiences/801": {},
    "PATCH /v2/campaigns/700/audiences/802": {},
    "POST /v2/campaigns/700/placements": {},
    "DELETE /v2/campaigns/700/placements/1": {},
    "PUT /v2/campaigns/700/audiences/order": {},
  });
  await pushCampaigns(api, { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps: { ios: "420" }, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] }, () => {});
  assert.equal(readLock(dir).sandboxes?.[BRANCH]?.campaigns?.onboarding?.ios?.id, "700");
});

test("a 404 from a child resource does not create a second campaign, and a created audience id survives a failed push", async () => {
  const dir = sandboxDir(BOUND);
  const full = { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps: { ios: "420" }, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] };
  await pushCampaigns(routedApi({ "GET /v2/campaigns?application_id=420": { data: [] }, "POST /v2/campaigns": CREATED, "PATCH /v2/campaigns/500/audiences/601": {} }).api, full, () => {});
  const [first] = CAMPAIGN.audiences;
  assert.ok(first);
  const edited: CampaignDefinitionShape = { ...CAMPAIGN, audiences: [{ id: "late", variants: [{ holdout: true, percentage: 100 }] }, first] };
  const live = { placements: [{ id: 1, event_name: "onboarding", enabled: true }, { id: 2, event_name: "settings", enabled: false }], audiences: [{ id: 601 }, { id: 602 }] };
  const failing = routedApi({
    "GET /v2/campaigns?application_id=420": { data: [] },
    "GET /v2/campaigns/500": live,
    "PATCH /v2/campaigns/500": {},
    "POST /v2/campaigns/500/audiences": { id: 604 },
    "PATCH /v2/campaigns/500/audiences/601": new ApiError("gone", 404),
  });
  await assert.rejects(pushCampaigns(failing.api, { ...full, campaigns: [{ id: "onboarding", definition: edited }] }, () => {}), /404/);
  assert.ok(!failing.sent.some((call) => call.method === "POST" && call.path === "/v2/campaigns"));
  const binding = readLock(dir).sandboxes?.[BRANCH]?.campaigns?.onboarding?.ios;
  assert.equal(binding?.id, "500");
  assert.equal(binding?.audiences.late, "604");
});

test("an audience whose create committed but whose answer was lost is adopted on the next push, not made twice", async () => {
  const dir = sandboxDir(BOUND);
  const full = { superwallDir: dir, sandbox: BRANCH, projectId: "70", apps: { ios: "420" }, campaigns: [{ id: "onboarding", definition: CAMPAIGN }] };
  await pushCampaigns(routedApi({ "GET /v2/campaigns?application_id=420": { data: [] }, "POST /v2/campaigns": CREATED, "PATCH /v2/campaigns/500/audiences/601": {} }).api, full, () => {});
  const edited: CampaignDefinitionShape = { ...CAMPAIGN, audiences: [...CAMPAIGN.audiences, { id: "late", variants: [{ holdout: true, percentage: 100 }] }] };
  const live = {
    placements: [{ id: 1, event_name: "onboarding", enabled: true }, { id: 2, event_name: "settings", enabled: false }],
    audiences: [{ id: 601 }, { id: 602 }, { id: 605, description: "Late" }],
  };
  const retry = routedApi({
    "GET /v2/campaigns?application_id=420": { data: [] },
    "GET /v2/campaigns/500": live,
    "PATCH /v2/campaigns/500": {},
    "PATCH /v2/campaigns/500/audiences/601": {},
    "PATCH /v2/campaigns/500/audiences/602": {},
    "PATCH /v2/campaigns/500/audiences/605": {},
    "PUT /v2/campaigns/500/audiences/order": {},
  });
  await pushCampaigns(retry.api, { ...full, campaigns: [{ id: "onboarding", definition: edited }] }, () => {});
  assert.ok(!retry.sent.some((call) => call.method === "POST"), JSON.stringify(retry.sent));
  assert.equal(readLock(dir).sandboxes?.[BRANCH]?.campaigns?.onboarding?.ios?.audiences.late, "605");
});
