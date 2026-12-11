import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { readLock, writeApp } from "@/core/paywalls/project/lock";
import { helpLine, runLine } from "../../helpers/command";
import { writeFakeFrameworkProject } from "../../helpers/framework";
import { routedApi } from "../../helpers/routed-api";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) fs.rmSync(roots.pop() as string, { recursive: true, force: true });
  process.exitCode = 0;
});

test("import has help", async () => {
  assert.match(await helpLine("import --help"), /import/);
});

test("import needs a superwall project", async () => {
  const result = await runLine("import --dir /nonexistent-superwall-project", { api: {} });
  assert.ok(result.said("error").length > 0);
});

test("import writes the environment's products and tracks them in the lock", async () => {
  const root = writeFakeFrameworkProject();
  roots.push(root);
  writeApp(root, "ios", "101");
  const { api } = routedApi({
    "GET /v2/projects": { data: [{ id: 7, name: "Acme", applications: [{ id: 101, platform: "ios" }] }] },
    "GET /v2/entitlements?project_id=7": { data: [{ id: 1, identifier: "pro" }] },
    "GET /v2/products?project_id=7": {
      data: [{ id: 5, identifier: "pro_999_month", store: "app_store", name: "Pro", entitlements: [1] }],
    },
    "GET /v2/campaigns?application_id=101": { data: [] },
  });
  const result = await runLine(`import --dir ${root} --json`, { api });
  assert.deepEqual((result.json as { imported: unknown[] }).imported, [
    { kind: "product", id: "pro-999-month", file: "products/pro-999-month.ts" },
  ]);
  assert.ok(fs.existsSync(path.join(root, "products", "pro-999-month.ts")));
  assert.equal(readLock(root).products?.["pro-999-month"]?.id, "5");
});
