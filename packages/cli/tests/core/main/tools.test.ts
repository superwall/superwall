import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { DocOperation } from "@/core/api/reference";
import type { Resource } from "@/core/main/catalog";
import { listResourceTools } from "@/core/main/tools";

const op = (method: string, path: string, extra: Partial<DocOperation> = {}): DocOperation => ({
  method,
  path,
  group: "Test",
  summary: `${method} ${path}`,
  params: [],
  returns: [],
  ...extra,
});

const home = process.env.SUPERWALL_HOME!;
mkdirSync(home, { recursive: true });
writeFileSync(
  join(home, "api-reference.json"),
  JSON.stringify({
    version: "test",
    fetchedAt: Date.now(), format: 2,
    operations: [
      op("GET", "/v3/users/{app_user_id}/aliases", {
        params: [
          { name: "app_user_id", in: "path", type: "string", required: true },
          { name: "application_id", in: "query", type: "string", required: true },
        ],
      }),
      op("POST", "/v2/paywalls", {
        body: [
          { name: "application_id", type: "string", required: true },
          { name: "name", type: "string", required: true },
        ],
      }),
      op("GET", "/v2/paywalls/{id}"),
    ],
  }),
);

const resource: Resource = {
  name: "things",
  summary: "Things",
  operations: [
    { name: "aliases", summary: "Aliases", effect: "read", method: "GET", path: "/v3/users/{app_user_id}/aliases" },
    { name: "create", summary: "Create", effect: "write", method: "POST", path: "/v2/paywalls" },
    { name: "get", summary: "One", effect: "read", method: "GET", path: "/v2/paywalls/{id}" },
  ],
};

test("an operation whose app id is a query or body field takes the app as an input, like the CLI's --app", async () => {
  const tools = new Map((await listResourceTools(resource, {})).map((tool) => [tool.words.join(" "), tool.input]));
  assert.ok(tools.get("aliases")?.properties.app, "the app fills application_id in the query");
  assert.ok(tools.get("create")?.properties.app, "the app fills application_id in the body");
  assert.equal(tools.get("create")?.properties.application_id, undefined);
  assert.deepEqual(tools.get("create")?.required, ["name"]);
  assert.equal(tools.get("get")?.properties.app, undefined, "an operation with no app in it takes none");
});

test("declared effects determine safety even when HTTP methods or names suggest otherwise", async () => {
  const operations = await listResourceTools({
    name: "effects",
    summary: "Effects",
    operations: [
      { name: "lookup", summary: "Read with POST", method: "POST", path: "/lookup", effect: "read" },
      { name: "get", summary: "Provision before reading", method: "GET", path: "/query", effect: "destructive" },
    ],
  }, {});
  assert.deepEqual(operations.map((operation) => operation.effect), ["read", "destructive"]);
});

const describedPaths = async (owner: Resource) => {
  const tools = await listResourceTools(owner, {});
  return new Map(tools.map((tool) => [
    tool.words.join(" "),
    Object.fromEntries(Object.entries(tool.input.properties).map(([name, schema]) => [name, schema.description])),
  ]));
};

test("a nested operation describes id as its owner's and every other path param by name", async () => {
  const campaigns = await describedPaths({
    name: "campaigns",
    summary: "Campaigns",
    operations: [{ name: "get", summary: "One", effect: "read", method: "GET", path: "/v2/campaigns/{id}" }],
    nested: [{
      name: "variants",
      summary: "Variants",
      operations: [
        { name: "weights", summary: "Weights", effect: "write", method: "PUT", path: "/v2/campaigns/{id}/audiences/{audience_id}/weights" },
        { name: "delete", summary: "Delete", effect: "destructive", method: "DELETE", path: "/v2/campaigns/{id}/audiences/{audience_id}/variants/{variant_id}" },
      ],
    }],
  });
  assert.deepEqual(campaigns.get("variants weights"), { id: "The campaign's id", audience_id: "The audience's id" });
  assert.deepEqual(campaigns.get("variants delete"), { id: "The campaign's id", audience_id: "The audience's id", variant_id: "The variant's id" });
  assert.deepEqual(campaigns.get("get"), { id: "The campaign's id" });

  const entitlements = await describedPaths({
    name: "entitlements",
    summary: "Entitlements",
    operations: [],
    nested: [{
      name: "grants",
      summary: "Grants",
      operations: [{ name: "delete", summary: "Delete", effect: "destructive", method: "DELETE", path: "/v2/entitlements/{id}/grants/{grant_id}" }],
    }],
  });
  assert.deepEqual(entitlements.get("grants delete"), { id: "The entitlement's id", grant_id: "The grant's id" });
});

test("an app user id is described as the user's app user ID", async () => {
  const users = await describedPaths({
    name: "users",
    summary: "Users",
    operations: [{ name: "aliases", summary: "Aliases", effect: "read", method: "GET", path: "/v3/users/{app_user_id}/aliases" }],
  });
  assert.equal(users.get("aliases")?.app_user_id, "The user's app user ID");
});
