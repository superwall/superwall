import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { helpLine, runLine } from "../../helpers/command";
import { restoreFetch, useFetch } from "../../helpers/fetch";
import { fakeResourceApi, op, writeApiIndex, type ApiCall } from "../../helpers/resources";

beforeEach(() => {
  useFetch([]);
  writeApiIndex([
    op("GET", "/v2/paywalls/{id}/versions", {
      params: [{ name: "starting_after", in: "query", type: "string", required: false }],
    }),
    op("PATCH", "/v2/paywalls/{id}", {
      body: [
        { name: "name", type: "string", required: false },
        { name: "notes", type: "string | null", required: false },
        { name: "url", type: "string", required: false },
        { name: "presentation_style", type: '"fullscreen" | "modal" | "push" | "drawer" | "popup" | "no_animation"', required: false },
        { name: "products", type: "object[]", required: false },
        { name: "feature_gating", type: '"gated" | "non_gated"', required: false },
        { name: "metadata", type: "object", required: false },
      ],
    }),
    op("POST", "/v2/paywalls/{id}/duplicate", {
      body: [{ name: "name", type: "string", required: false, description: "Name of the copy" }],
    }),
  ]);
});

afterEach(() => {
  restoreFetch();
  process.exitCode = 0;
});

test("paywalls list reads the app's paywalls", async () => {
  const calls: ApiCall[] = [];
  const rows = [{ id: "w1", name: "Pro" }];
  const api = fakeResourceApi(calls, { "LIST /v2/paywalls?application_id=5861": rows });

  const result = await runLine("paywalls list --app 5861 --json", { api });

  assert.deepEqual(calls, [{ method: "LIST", path: "/v2/paywalls?application_id=5861" }]);
  assert.deepEqual(result.json, rows);
});

test("a paged list operation walks every page through the API's lister", async () => {
  const calls: ApiCall[] = [];
  const versions = [{ id: "v2", version: 2 }, { id: "v1", version: 1 }];
  const api = fakeResourceApi(calls, { "LIST /v2/paywalls/208540/versions": versions });

  const result = await runLine("paywalls versions 208540 --json", { api });

  assert.deepEqual(calls, [{ method: "LIST", path: "/v2/paywalls/208540/versions" }]);
  assert.deepEqual(result.json, versions);
});

test("duplicating a paywall sends its typed body and reports it done", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "POST /v2/paywalls/208540/duplicate": { id: 208541, name: "Pro copy" } });

  const result = await runLine("paywalls duplicate 208540 --name Pro-copy", { api });

  assert.deepEqual(calls, [{ method: "POST", path: "/v2/paywalls/208540/duplicate", body: { name: "Pro-copy" } }]);
  assert.deepEqual(result.said("success"), ["Copy a paywall — done"]);
  assert.match(result.said("report").join(), /name +Pro copy/);
});

test("archiving a paywall needs --yes outside a terminal; unarchiving does not", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls);

  const refused = await runLine("paywalls archive 208540 --json", { api });
  assert.match((refused.json as { error: { message: string } }).error.message, /Pass --yes to go ahead/);
  await runLine("paywalls unarchive 208540 --json", { api });

  assert.deepEqual(calls, [{ method: "POST", path: "/v2/paywalls/208540/unarchive", body: {} }]);
});

test("paywalls --help lists its operations, and get --help names its argument", async () => {
  const help = await helpLine("paywalls --help");
  assert.match(help, /Paywalls in the dashboard/);
  assert.match(help, /versions +<paywall> +Versions pushed from code/);

  const get = await helpLine("paywalls get --help");
  assert.match(get, /<paywall> +The paywall's id/);
  assert.match(get, /Flags come from the API reference, which couldn't be loaded/);
});

const PAYWALL = {
  id: "208540",
  object: "paywall",
  application_id: "5861",
  name: "Pro",
  notes: null,
  identifier: "pro",
  paywall_url: "https://paywalls.example.com/pro",
  presentation_style: "fullscreen",
  status: "draft",
  version: 3,
  headless: false,
  products: [{ store: "app-store", identifier: "pro.yearly", reference_name: "primary" }],
  feature_gating: "non_gated",
  metadata: { team: "growth", tier: "pro" },
  updated_at: "2026-12-01T10:00:00.000Z",
  archived: false,
};

function paywallFile(name: string, value: unknown): string {
  const path = join(process.env.SUPERWALL_HOME ?? "", name);
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value, null, 2));
  return path;
}

test("paywalls update sends its fields as typed flags, after --yes", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls);

  const refused = await runLine("paywalls update 208540 --presentation-style modal --json", { api });
  assert.match((refused.json as { error: { message: string } }).error.message, /Pass --yes to go ahead/);
  await runLine("paywalls update 208540 --presentation-style modal --name Spring --yes --json", { api });

  assert.deepEqual(calls, [
    { method: "PATCH", path: "/v2/paywalls/208540", body: { presentation_style: "modal", name: "Spring" } },
  ]);
});

test("paywalls update --file sends only what the edited file changed, by the id it was fetched from", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/paywalls/208540": PAYWALL });
  const file = paywallFile("edited.json", {
    ...PAYWALL,
    status: "live",
    name: "Pro (spring)",
    metadata: { tier: "pro", team: "growth" },
    products: [...PAYWALL.products, { store: "app-store", identifier: "pro.monthly", reference_name: "secondary" }],
  });

  await runLine(`paywalls update --file ${file} --yes --json`, { api });

  assert.deepEqual(calls, [
    { method: "GET", path: "/v2/paywalls/208540" },
    {
      method: "PATCH",
      path: "/v2/paywalls/208540",
      body: {
        name: "Pro (spring)",
        products: [
          { store: "app-store", identifier: "pro.yearly", reference_name: "primary" },
          { store: "app-store", identifier: "pro.monthly", reference_name: "secondary" },
        ],
      },
    },
  ]);
});

test("paywalls update --file lets a flag win over the file, and names the fields it sends", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/paywalls/208540": PAYWALL });
  const file = paywallFile("fields.json", { name: "From file", feature_gating: "gated" });

  const result = await runLine(`paywalls update 208540 --file ${file} --name From-flag -d notes=hi --yes`, { api });

  assert.deepEqual(calls.at(-1), {
    method: "PATCH",
    path: "/v2/paywalls/208540",
    body: { name: "From-flag", feature_gating: "gated", notes: "hi" },
  });
  assert.deepEqual(result.said("info"), [`From ${file}: feature_gating`]);
});

test("paywalls update --file with nothing changed sends no write", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/paywalls/208540": PAYWALL });
  const file = paywallFile("same.json", PAYWALL);

  const result = await runLine(`paywalls update --file ${file} --json`, { api });

  assert.deepEqual(calls, [{ method: "GET", path: "/v2/paywalls/208540" }]);
  assert.deepEqual(result.json, PAYWALL);
});

test("paywalls update --file refuses a paywall changed after the file was fetched, unless --force", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, {
    "GET /v2/paywalls/208540": { ...PAYWALL, updated_at: "2026-12-02T09:00:00.000Z" },
  });
  const file = paywallFile("stale.json", { ...PAYWALL, name: "Mine" });

  const refused = await runLine(`paywalls update --file ${file} --yes --json`, { api });
  assert.match(
    (refused.json as { error: { message: string } }).error.message,
    /changed after .* was fetched \(updated_at 2026-12-01T10:00:00.000Z, now 2026-12-02T09:00:00.000Z\)/,
  );
  assert.equal(calls.filter((call) => call.method === "PATCH").length, 0);

  await runLine(`paywalls update --file ${file} --force --yes --json`, { api });
  assert.deepEqual(calls.at(-1), { method: "PATCH", path: "/v2/paywalls/208540", body: { name: "Mine" } });
});

test("paywalls update --file refuses a key it doesn't take, another paywall's file, and a file without an id", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/paywalls/208540": PAYWALL });
  const message = async (line: string) =>
    ((await runLine(line, { api })).json as { error: { message: string } }).error.message;

  assert.match(await message(`paywalls update --file ${paywallFile("typo.json", { nmae: "x" })} --json`), /"nmae", which a paywall update doesn't take/);
  assert.match(await message(`paywalls update 1 --file ${paywallFile("other.json", PAYWALL)} --json`), /fetched from paywall 208540, not 1/);
  assert.match(await message(`paywalls update --file ${paywallFile("bare.json", { name: "x" })} --json`), /doesn't say which paywall it is/);
  assert.match(await message(`paywalls update 208540 --file ${paywallFile("list.json", "[1]")} --json`), /isn't a JSON object/);
  assert.match(await message("paywalls update 208540 --force --json"), /--force goes with --file/);
  assert.deepEqual(calls, []);
});

test("paywalls update --file --dry-run reads the paywall and prints the PATCH without sending it", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/paywalls/208540": PAYWALL });
  const file = paywallFile("dry.json", { ...PAYWALL, presentation_style: "drawer" });

  const result = await runLine(`paywalls update --file ${file} --dry-run --json`, { api });

  assert.deepEqual(calls, [{ method: "GET", path: "/v2/paywalls/208540" }]);
  assert.deepEqual(result.json, { method: "PATCH", path: "/v2/paywalls/208540", body: { presentation_style: "drawer" } });
});

test("paywalls update --file works without the API reference, from the fields it knows a paywall takes", async () => {
  writeApiIndex([]);
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/paywalls/208540": PAYWALL });
  const file = paywallFile("offline.json", { ...PAYWALL, feature_gating: "gated", metadata: { tier: "max" } });

  await runLine(`paywalls update --file ${file} --yes --json`, { api });

  assert.deepEqual(calls.at(-1), {
    method: "PATCH",
    path: "/v2/paywalls/208540",
    body: { feature_gating: "gated", metadata: { tier: "max" } },
  });
});
