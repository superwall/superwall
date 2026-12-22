import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createSuperwallApi } from "@/core/api/client";
import {
  asaApiConnected,
  asaAttributionOnly,
  asaProxy,
  asaUpstreamPath,
  listAsaApps,
  pickAsaApp,
  toAsaApp,
  type AsaApp,
} from "@/core/apple-search-ads/client";
import type { Session } from "@/core/account/storage";
import { restoreFetch } from "../../helpers/fetch";

afterEach(() => restoreFetch());

const SESSION: Session = {
  apiKey: "sk_x",
  host: "https://api.example.com",
  createdAt: "n",
};
const api = createSuperwallApi(SESSION).forOrg("77");

function record(body: unknown = { data: [] }): {
  url?: string;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
} {
  const rec: { url?: string; method?: string; body?: unknown; headers?: Record<string, string> } =
    {};
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    rec.url = String(input);
    rec.method = init.method;
    rec.body = init.body ? JSON.parse(String(init.body)) : undefined;
    rec.headers = init.headers as Record<string, string>;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return rec;
}

test("asaUpstreamPath prefixes the Platform API's /v1 unless a version is already given", () => {
  assert.equal(asaUpstreamPath("/campaigns"), "/v1/campaigns");
  assert.equal(asaUpstreamPath("/campaigns/query"), "/v1/campaigns/query");
  assert.equal(asaUpstreamPath("/v1/campaigns"), "/v1/campaigns");
  assert.equal(asaUpstreamPath("/v1"), "/v1");
  assert.equal(asaUpstreamPath("/v1?x=1"), "/v1?x=1");
  assert.equal(asaUpstreamPath("/v10/campaigns"), "/v1/v10/campaigns");
  assert.equal(asaUpstreamPath("/api/v5/campaigns"), "/api/v5/campaigns");
  assert.throws(() => asaUpstreamPath("campaigns"), /must start with/);
});

test("asaProxy targets the org's proxy for the app and forwards the ad account context", async () => {
  const rec = record();
  await asaProxy(api, "5", "get", "/campaigns?limit=1", undefined, { adAccountId: "9" });
  assert.equal(
    rec.url,
    "https://api.example.com/v2/organizations/77/apple-search-ads/proxy/5/v1/campaigns?limit=1",
  );
  assert.equal(rec.method, "GET");
  assert.equal(rec.headers?.["x-ap-context"], "adAccountId=9");

  await asaProxy(api, "5", "post", "/campaigns/query", { filters: [] });
  assert.equal(rec.method, "POST");
  assert.deepEqual(rec.body, { filters: [] });
  assert.equal(rec.headers?.["x-ap-context"], undefined);

  await asaProxy(api, "5", "put", "/campaigns/1");
  assert.equal(rec.method, "PUT");
  assert.deepEqual(rec.body, {});

  await asaProxy(api, "5", "delete", "/campaigns/1");
  assert.equal(rec.method, "DELETE");
  assert.equal(rec.body, undefined);

  await assert.rejects(asaProxy(api, "5", "patch", "/campaigns/1"), /Unsupported method/);
});

test("asaProxy needs the app's account", async () => {
  const orgless = createSuperwallApi(SESSION);
  await assert.rejects(asaProxy(orgless, "5", "get", "/me"), /needs the app's account/);
});

test("listAsaApps flattens iOS apps with their connection state", async () => {
  record({
    data: [
      {
        id: 1,
        name: "Acme",
        applications: [
          { id: 10, name: "Acme iOS", platform: "ios", apple_search_ads_configured: true },
          { id: 11, name: "Acme Android", platform: "android", apple_search_ads_configured: true },
          { id: 12, name: "Acme Web", platform: "web" },
          { id: 13, name: "Acme iOS 2", platform: "iOS", apple_search_ads_configured: false },
        ],
      },
      { id: 2, name: "Empty" },
    ],
  });
  const apps = await listAsaApps(api);
  assert.deepEqual(apps, [
    { id: "10", name: "Acme iOS", project: "Acme", connected: true, attributionOnly: false },
    { id: "13", name: "Acme iOS 2", project: "Acme", connected: false, attributionOnly: false },
  ]);
});

test("pickAsaApp resolves the flag, the single connected app, or explains", () => {
  const apps: AsaApp[] = [
    { id: "10", name: "Acme iOS", connected: true, attributionOnly: false },
    { id: "13", name: "Other", connected: false, attributionOnly: false },
  ];
  assert.equal(pickAsaApp(apps, "13").id, "13");
  assert.equal(pickAsaApp(apps, "Acme iOS").id, "10");
  assert.equal(pickAsaApp(apps, undefined).id, "10");
  assert.throws(() => pickAsaApp(apps, "99"), /No iOS app 99/);
  assert.throws(() => pickAsaApp([apps[1]!], undefined), /isn't connected on any app/);
  assert.throws(
    () => pickAsaApp([apps[0]!, { id: "20", name: "Two", connected: true, attributionOnly: false }], undefined),
    /connected on several apps \(Acme iOS \(10\), Two \(20\)\)/,
  );
});

test("asaProxy sends an empty object for a body-less POST and a PUT's body as given", async () => {
  const rec = record();
  await asaProxy(api, "5", "POST", "/campaigns/find");
  assert.equal(rec.method, "POST");
  assert.deepEqual(rec.body, {});
  await asaProxy(api, "5", "PUT", "/campaigns/1", { status: "PAUSED" });
  assert.equal(rec.method, "PUT");
  assert.deepEqual(rec.body, { status: "PAUSED" });
});

test("listAsaApps treats an app without a platform as iOS and keeps its project's organization", async () => {
  record({ data: [{ id: 1, name: "Acme", organization_id: 4, applications: [{ id: 10 }] }] });
  assert.deepEqual(await listAsaApps(api), [
    { id: "10", name: undefined, project: "Acme", organizationId: "4", connected: false, attributionOnly: false },
  ]);
});

test("pickAsaApp names unnamed apps by id when several are connected", () => {
  assert.throws(
    () => pickAsaApp([{ id: "10", connected: true, attributionOnly: false }, { id: "20", name: "Two", connected: true, attributionOnly: false }], undefined),
    { message: "Apple Search Ads is connected on several apps (10 (10), Two (20)). Pass --app <id>." },
  );
});

test("asaApiConnected trusts the API-connected field and falls back to the configured flag without it", () => {
  assert.equal(asaApiConnected({ id: 1, apple_search_ads_configured: true, apple_search_ads_api_connected: true }), true);
  assert.equal(asaApiConnected({ id: 1, apple_search_ads_configured: true, apple_search_ads_api_connected: false }), false);
  assert.equal(asaApiConnected({ id: 1, apple_search_ads_configured: false, apple_search_ads_api_connected: true }), true);
  assert.equal(asaApiConnected({ id: 1, apple_search_ads_configured: true }), true);
  assert.equal(asaApiConnected({ id: 1, apple_search_ads_configured: false }), false);
  assert.equal(asaApiConnected({ id: 1 }), false);
});

test("asaAttributionOnly marks a configured app the proxy won't accept", () => {
  assert.equal(asaAttributionOnly({ id: 1, apple_search_ads_configured: true, apple_search_ads_api_connected: false }), true);
  assert.equal(asaAttributionOnly({ id: 1, apple_search_ads_configured: true, apple_search_ads_api_connected: true }), false);
  assert.equal(asaAttributionOnly({ id: 1, apple_search_ads_configured: true }), false);
  assert.equal(asaAttributionOnly({ id: 1, apple_search_ads_configured: false, apple_search_ads_api_connected: false }), false);
});

test("toAsaApp counts a configured app without a complete API key as attribution only, not connected", () => {
  assert.deepEqual(
    toAsaApp(
      { id: 1, name: "Acme", organization_id: 14145 },
      { id: 28827, name: "Shirts", apple_search_ads_configured: true, apple_search_ads_api_connected: false },
    ),
    { id: "28827", name: "Shirts", project: "Acme", organizationId: "14145", connected: false, attributionOnly: true },
  );
});

test("pickAsaApp names attribution-only apps without claiming their mode, and says what they need", () => {
  assert.throws(
    () =>
      pickAsaApp(
        [
          { id: "28827", name: "Shirts", connected: false, attributionOnly: true },
          { id: "37831", connected: false, attributionOnly: true },
          { id: "5", name: "Off", connected: false, attributionOnly: false },
        ],
        undefined,
      ),
    {
      message:
        "Apple Search Ads isn't connected on any app. Shirts (28827), 37831 (37831) have attribution only, without a complete Apple Ads API key; API calls need Advanced mode with the Client ID, Team ID and Key ID saved. Connect it in the dashboard (app → Integrations → Apple Search Ads → Advanced), or pass --app <id>.",
    },
  );
  assert.throws(() => pickAsaApp([{ id: "28827", name: "Shirts", connected: false, attributionOnly: true }], undefined), /Shirts \(28827\) has attribution only, without a complete Apple Ads API key/);
});
