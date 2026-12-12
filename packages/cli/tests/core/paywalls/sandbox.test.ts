import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { ApiError } from "@/core/api/client";
import { parseSandbox } from "@/core/api/resources";
import { productionProjectId, sandboxState } from "@/core/paywalls/sandbox";
import { readLock, writeApp, writeSandbox } from "@/core/paywalls/project/lock";
import { runLine } from "../../helpers/command";
import { writeFakeFrameworkProject } from "../../helpers/framework";
import { recordingRenderer, type RendererCall } from "../../helpers/renderer";
import { routedApi } from "../../helpers/routed-api";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) fs.rmSync(roots.pop() as string, { recursive: true, force: true });
  process.exitCode = 0;
});

function project(branch?: string): string {
  const root = writeFakeFrameworkProject();
  roots.push(root);
  if (branch !== undefined) execFileSync("git", ["init", "--quiet", "-b", branch], { cwd: root });
  writeApp(root, "ios", "101");
  writeApp(root, "android", "102");
  return root;
}

const PROJECTS = {
  data: [
    { id: 7, name: "Acme", applications: [{ id: 101, platform: "ios" }, { id: 102, platform: "android" }] },
    { id: 8, name: "Other", applications: [{ id: 201, platform: "ios" }] },
  ],
};

const SANDBOX = {
  id: "sbx_1",
  name: "feat/onboarding",
  project_id: 7,
  sandbox_project_id: 70,
  created_at: "2026-12-10T10:00:00Z",
  applications: [
    { id: 1101, platform: "iOS", sandbox_of: 101, public_api_key: "pk_sandbox_ios" },
    { id: 1102, platform: "android", sandbox_of: 102, public_api_key: "pk_sandbox_android" },
  ],
};

const confirming = (calls: RendererCall[], answer: boolean) => ({
  ...recordingRenderer(calls),
  confirm: async (value: unknown) => (calls.push({ method: "confirm", value }), answer),
});

test("create branches the project for the current git branch and records it in superwall.lock", async () => {
  const root = project("feat/onboarding");
  const { api, sent } = routedApi({ "GET /v2/projects": PROJECTS, "POST /v2/projects/7/sandboxes": SANDBOX });
  const result = await runLine(`sandbox create --dir ${root}`, { api });
  assert.deepEqual(sent.at(-1), { method: "POST", path: "/v2/projects/7/sandboxes", body: { name: "feat/onboarding" } });
  assert.deepEqual(readLock(root).sandboxes, {
    "feat/onboarding": {
      id: "sbx_1",
      projectId: "70",
      createdAt: "2026-12-10T10:00:00Z",
      apps: { ios: "1101", android: "1102" },
      keys: { ios: "pk_sandbox_ios", android: "pk_sandbox_android" },
      paywalls: {},
      funnels: {},
    },
  });
  assert.match(result.said("success").join(), /Created sandbox "feat\/onboarding"/);
  assert.match(JSON.stringify(result.calls), /public key pk_sandbox_ios/);
});

test("create takes a name of its own, and reports JSON", async () => {
  const root = project();
  const { api, sent } = routedApi({
    "GET /v2/projects": PROJECTS,
    "POST /v2/projects/7/sandboxes": { ...SANDBOX, name: "trial" },
  });
  const result = await runLine(`sandbox create trial --dir ${root} --json`, { api });
  assert.deepEqual(sent.at(-1)?.body, { name: "trial" });
  assert.equal((result.json as { created: boolean }).created, true);
  assert.equal((result.json as { name: string }).name, "trial");
});

test("create off a git branch asks for a name and calls nothing", async () => {
  const root = project();
  const { api, sent } = routedApi({});
  const head = process.env.GITHUB_HEAD_REF;
  delete process.env.GITHUB_HEAD_REF;
  const result = await runLine(`sandbox create --dir ${root}`, { api }).finally(() => {
    if (head !== undefined) process.env.GITHUB_HEAD_REF = head;
  });
  assert.match(result.said("error").join(), /Not on a git branch/);
  assert.deepEqual(sent, []);
});

test("create is a no-op for a sandbox superwall.lock already has", async () => {
  const root = project("feat/onboarding");
  writeSandbox(root, "feat/onboarding", sandboxState(parseSandbox(SANDBOX), { ios: "101", android: "102" }));
  const { api, sent } = routedApi({});
  const result = await runLine(`sandbox create --dir ${root}`, { api });
  assert.deepEqual(sent, []);
  assert.match(JSON.stringify(result.calls), /already exists/);
  const json = await runLine(`sandbox create --dir ${root} --json`, { api });
  assert.equal((json.json as { created: boolean }).created, false);
});

test("create adopts a sandbox a teammate made under the same name", async () => {
  const root = project("feat/onboarding");
  const { api } = routedApi({
    "GET /v2/projects": PROJECTS,
    "POST /v2/projects/7/sandboxes": new ApiError("POST /v2/projects/7/sandboxes", 409, '{"message":"taken"}'),
    "GET /v2/projects/7/sandboxes": { data: [SANDBOX] },
  });
  await runLine(`sandbox create --dir ${root}`, { api });
  assert.equal(readLock(root).sandboxes?.["feat/onboarding"]?.id, "sbx_1");
});

test("create passes on any other refusal, and a 409 with no such sandbox", async () => {
  const root = project("feat/onboarding");
  const refused = new ApiError("POST /v2/projects/7/sandboxes", 409, '{"message":"taken"}');
  const { api } = routedApi({
    "GET /v2/projects": PROJECTS,
    "POST /v2/projects/7/sandboxes": refused,
    "GET /v2/projects/7/sandboxes": { data: [] },
  });
  const result = await runLine(`sandbox create --dir ${root}`, { api });
  assert.match(result.said("error").join(), /taken/);
  assert.equal(readLock(root).sandboxes, undefined);
  const forbidden = routedApi({
    "GET /v2/projects": PROJECTS,
    "POST /v2/projects/7/sandboxes": new ApiError("POST", 403, '{"message":"no access"}'),
  });
  assert.match((await runLine(`sandbox create --dir ${root}`, { api: forbidden.api })).said("error").join(), /no access/);
});

test("the production project is the one that holds the bound apps", async () => {
  const { api } = routedApi({ "GET /v2/projects": PROJECTS });
  assert.equal(await productionProjectId(api, { ios: "101" }), "7");
  await assert.rejects(productionProjectId(api, { ios: "999" }), /No project your account reaches/);
  await assert.rejects(productionProjectId(api, { ios: "101", web: "201" }), /No project your account reaches/);
  await assert.rejects(productionProjectId(api, { ios: "101", android: "999" }), /No project your account reaches/);
});

test("sandbox apps map to platforms by the app they copy, else by their own platform", () => {
  const sandbox = parseSandbox({
    id: 5,
    name: "x",
    applications: [
      { id: 1, platform: "web" },
      { id: 2, platform: "ios", sandbox_of: "999" },
      { id: 3, platform: "ios", sandbox_of: "101" },
      { id: 4, platform: "tvos" },
      "junk",
    ],
  });
  assert.deepEqual(sandboxState(sandbox, { ios: "101" }), {
    id: "5",
    projectId: "",
    apps: { web: "1", ios: "3" },
    keys: {},
    paywalls: {},
    funnels: {},
  });
  assert.throws(() => parseSandbox({ name: "x" }), /no id or name/);
  assert.throws(() => parseSandbox("x"), /no id or name/);
});

test("list marks the current branch's sandbox and what superwall.lock does not know", async () => {
  const root = project("feat/onboarding");
  writeSandbox(root, "feat/onboarding", sandboxState(parseSandbox(SANDBOX), { ios: "101", android: "102" }));
  writeSandbox(root, "stale", { id: "sbx_old", projectId: "71", apps: {}, keys: {}, paywalls: {}, funnels: {} });
  const { api } = routedApi({
    "GET /v2/projects": PROJECTS,
    "GET /v2/projects/7/sandboxes": { data: [SANDBOX, { id: "sbx_2", name: "pricing", applications: [] }] },
  });
  const result = await runLine(`sandbox list --dir ${root} --json`, { api });
  assert.deepEqual(
    (result.json as { data: { name: string; current: boolean; inLock: boolean; onSuperwall: boolean }[] }).data.map(
      ({ name, current, inLock, onSuperwall }) => ({ name, current, inLock, onSuperwall }),
    ),
    [
      { name: "feat/onboarding", current: true, inLock: true, onSuperwall: true },
      { name: "pricing", current: false, inLock: false, onSuperwall: true },
      { name: "stale", current: false, inLock: true, onSuperwall: false },
    ],
  );
  const rendered = await runLine(`sandbox list --dir ${root}`, { api });
  const text = JSON.stringify(rendered.calls);
  assert.match(text, /"badge":"current"/);
  assert.match(text, /not in superwall.lock/);
  assert.match(text, /gone from Superwall/);
});

test("list warns when superwall.lock points at an older sandbox of the same name", async () => {
  const root = project("main");
  writeSandbox(root, "pricing", { id: "sbx_old", projectId: "71", apps: {}, keys: {}, paywalls: {}, funnels: {} });
  const { api } = routedApi({
    "GET /v2/projects": PROJECTS,
    "GET /v2/projects/7/sandboxes": { data: [{ id: "sbx_2", name: "pricing", applications: [] }] },
  });
  const json = await runLine(`sandbox list --dir ${root} --json`, { api });
  assert.deepEqual(
    (json.json as { data: { stale?: boolean; lockedId?: string }[] }).data.map(({ stale, lockedId }) => ({ stale, lockedId })),
    [{ stale: true, lockedId: "sbx_old" }],
  );
  const rendered = await runLine(`sandbox list --dir ${root}`, { api });
  assert.match(JSON.stringify(rendered.calls), /still points at sbx_old/);
  assert.match(JSON.stringify(rendered.calls), /sandbox create \\"pricing\\"/);
});

test("list needs a bound project, and says when there are none", async () => {
  const root = writeFakeFrameworkProject();
  roots.push(root);
  const unbound = await runLine(`sandbox list --dir ${root}`, { api: routedApi({}).api });
  assert.match(unbound.said("error").join(), /isn't bound to an app yet/);
  const bound = project();
  const { api } = routedApi({ "GET /v2/projects": PROJECTS, "GET /v2/projects/7/sandboxes": { data: [] } });
  const empty = await runLine(`sandbox list --dir ${bound}`, { api });
  assert.match(JSON.stringify(empty.calls), /No sandboxes yet/);
});

test("delete asks first, then deletes and forgets the sandbox", async () => {
  const root = project("feat/onboarding");
  writeSandbox(root, "feat/onboarding", sandboxState(parseSandbox(SANDBOX), { ios: "101" }));
  const { api, sent } = routedApi({ "DELETE /v2/sandboxes/sbx_1": {} });

  const declined: RendererCall[] = [];
  await runLine(`sandbox delete --dir ${root}`, { api, interactive: true, renderer: confirming(declined, false) });
  assert.deepEqual(sent, []);
  assert.ok(readLock(root).sandboxes?.["feat/onboarding"]);

  const accepted: RendererCall[] = [];
  await runLine(`sandbox delete --dir ${root}`, { api, interactive: true, renderer: confirming(accepted, true) });
  assert.deepEqual(sent, [{ method: "DELETE", path: "/v2/sandboxes/sbx_1" }]);
  assert.equal(readLock(root).sandboxes, undefined);
  assert.match(JSON.stringify(accepted), /Deleted sandbox \\"feat\/onboarding\\"/);
  assert.match(JSON.stringify(declined), /Nothing was deleted/);
});

test("delete without a terminal needs --yes", async () => {
  const root = project("feat/onboarding");
  writeSandbox(root, "feat/onboarding", sandboxState(parseSandbox(SANDBOX), { ios: "101" }));
  const { api, sent } = routedApi({ "DELETE /v2/sandboxes/sbx_1": {} });
  const result = await runLine(`sandbox delete --dir ${root}`, { api });
  assert.match(result.said("error").join(), /Pass --yes/);
  assert.deepEqual(sent, []);
  const json = await runLine(`sandbox delete --dir ${root} --yes --json`, { api });
  assert.deepEqual(json.json, { name: "feat/onboarding", id: "sbx_1", deleted: true });
});

test("delete finds a sandbox only Superwall knows, and forgets one already gone", async () => {
  const root = project();
  const { api, sent } = routedApi({
    "GET /v2/projects": PROJECTS,
    "GET /v2/projects/7/sandboxes": { data: [SANDBOX] },
    "DELETE /v2/sandboxes/sbx_1": {},
  });
  await runLine(`sandbox delete feat/onboarding --dir ${root} --yes`, { api });
  assert.deepEqual(sent.at(-1), { method: "DELETE", path: "/v2/sandboxes/sbx_1" });

  writeSandbox(root, "gone", { id: "sbx_9", projectId: "79", apps: {}, keys: {}, paywalls: {}, funnels: {} });
  const missing = routedApi({ "DELETE /v2/sandboxes/sbx_9": new ApiError("DELETE", 404, "") });
  const result = await runLine(`sandbox delete gone --dir ${root} --yes`, { api: missing.api });
  assert.match(result.said("success").join(), /already gone/);
  assert.equal(readLock(root).sandboxes, undefined);

  writeSandbox(root, "broken", { id: "sbx_8", projectId: "78", apps: {}, keys: {}, paywalls: {}, funnels: {} });
  const failing = routedApi({ "DELETE /v2/sandboxes/sbx_8": new ApiError("DELETE", 500, '{"message":"boom"}') });
  assert.match((await runLine(`sandbox delete broken --dir ${root} --yes`, { api: failing.api })).said("error").join(), /boom/);
  assert.ok(readLock(root).sandboxes?.broken);
});

test("delete names a sandbox nobody has", async () => {
  const root = project();
  const { api } = routedApi({ "GET /v2/projects": PROJECTS, "GET /v2/projects/7/sandboxes": { data: [] } });
  const result = await runLine(`sandbox delete nope --dir ${root} --yes`, { api });
  assert.match(result.said("error").join(), /no sandbox "nope"/);
  const unbound = writeFakeFrameworkProject();
  roots.push(unbound);
  const bare = await runLine(`sandbox delete nope --dir ${unbound} --yes`, { api: routedApi({}).api });
  assert.match(bare.said("error").join(), /no sandbox "nope"/);
  assert.ok(fs.existsSync(path.join(root, "superwall.lock")));
});

test("a copy of the explicitly bound production app wins its platform over an earlier fallback copy", () => {
  const sandbox = parseSandbox({
    id: 6,
    name: "y",
    applications: [
      { id: 10, platform: "ios", sandbox_of: "999" },
      { id: 11, platform: "ios", sandbox_of: "101" },
    ],
  });
  assert.equal(sandboxState(sandbox, { ios: "101" }).apps.ios, "11");
});
