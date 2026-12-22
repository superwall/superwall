import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { ascRoutes, link, one, page } from "../../../helpers/asc-proxy";
import { runLine } from "../../../helpers/command";

afterEach(() => {
  process.exitCode = 0;
});

test("asc submit takes repeated ids, through the parser", async () => {
  const { api, writes } = ascRoutes({
    "GET /v1/subscriptions/601/versions": page([one("subscriptionVersions", "V1", { version: 1 })]),
    "GET /v1/subscriptions/602/versions": page([one("subscriptionVersions", "V2", { version: 1 })]),
    "GET /v1/subscriptions/601?include=group": { data: one("subscriptions", "601", {}, { group: link("subscriptionGroups", "201") }) },
    "GET /v1/subscriptions/602?include=group": { data: one("subscriptions", "602", {}, { group: link("subscriptionGroups", "201") }) },
    "GET /v1/subscriptionGroups/201/versions": page([one("subscriptionGroupVersions", "GV1", { version: 1, state: "PREPARE_FOR_SUBMISSION" })]),
    "GET /v1/reviewSubmissions?filter[app]=555&filter[state]=READY_FOR_REVIEW&filter[platform]=IOS&limit=1": page([one("reviewSubmissions", "RS0")]),
    "GET /v1/reviewSubmissions/RS0/items?include=appStoreVersion,subscriptionGroupVersion,subscriptionVersion,inAppPurchaseVersion&limit=200": page([]),
  });
  const result = await runLine("asc submit --asc-app 555 --subscription 601 --subscription 602 --dry-run --json", { api });
  assert.deepEqual(writes(), []);
  assert.equal((result.json as { requests: unknown[] }).requests.length, 11);
});
