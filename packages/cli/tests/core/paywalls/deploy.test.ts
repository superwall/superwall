import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { afterEach, test } from "node:test";
import { ApiError } from "@/core/api/client";
import { moveToProduction, productionIds, renderDiff } from "@/core/paywalls/deploy";
import { readLock, writeApp, writeSandbox, type SandboxState } from "@/core/paywalls/project/lock";
import { runLine } from "../../helpers/command";
import { writeFakeFrameworkProject } from "../../helpers/framework";
import { recordingRenderer, type RendererCall } from "../../helpers/renderer";
import { routedApi } from "../../helpers/routed-api";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) fs.rmSync(roots.pop() as string, { recursive: true, force: true });
  process.exitCode = 0;
});

const SANDBOX: SandboxState = {
  id: "sbx_1",
  projectId: "70",
  apps: { ios: "1101" },
  keys: { ios: "pk" },
  paywalls: { onboarding: { ios: { paywallId: "5001" } } },
  funnels: {},
  products: { pro: { id: "p_s", digest: "d1" } },
  campaigns: { welcome: { ios: { id: "c_s", audiences: { everyone: "a_s" }, digest: "d2" } } },
};

function project(): string {
  const root = writeFakeFrameworkProject();
  roots.push(root);
  writeApp(root, "ios", "101");
  writeSandbox(root, "feat/x", structuredClone(SANDBOX));
  return root;
}

const DIFF = {
  revision: "rev_1",
  changes: [
    { kind: "campaign", action: "create", id: "c_s", summary: "welcome" },
    { kind: "product", action: "update", id: "p_s", production_id: "p_9", summary: "price" },
    { kind: "paywall", action: "create", id: "5001", summary: "onboarding" },
  ],
  conflicts: [],
};

const DEPLOYED = {
  commit: "ignored",
  mapping: [
    { kind: "campaign", id: "c_s", production_id: "c_9" },
    { kind: "audience", id: "a_s", production_id: "a_9" },
    { kind: "paywall", id: "5001", production_id: "9001" },
  ],
};

const confirming = (calls: RendererCall[], answer: boolean) => ({
  ...recordingRenderer(calls),
  confirm: async (value: unknown) => (calls.push({ method: "confirm", value }), answer),
});

const base = (root: string): string => `deploy --dir ${root} --sandbox feat/x`;

test("dry run lists the diff by kind and writes nothing", async () => {
  const root = project();
  const before = fs.readFileSync(`${root}/superwall.lock`, "utf8");
  const { api, sent } = routedApi({ "GET /v2/sandboxes/sbx_1/diff": DIFF });
  const result = await runLine(`${base(root)} --dry-run`, { api });
  assert.deepEqual(sent, [{ method: "GET", path: "/v2/sandboxes/sbx_1/diff" }]);
  assert.equal(fs.readFileSync(`${root}/superwall.lock`, "utf8"), before);
  const text = JSON.stringify(result.calls);
  assert.ok(text.indexOf("product p_s") < text.indexOf("paywall 5001"));
  assert.ok(text.indexOf("paywall 5001") < text.indexOf("campaign c_s"));
  assert.match(text, /~ product p_s \(production p_9\): price/);
});

test("dry run --json reports the diff", async () => {
  const root = project();
  const { api } = routedApi({ "GET /v2/sandboxes/sbx_1/diff": DIFF });
  const result = await runLine(`${base(root)} --dry-run --json`, { api });
  const json = result.json as { dryRun: boolean; revision: string; changes: unknown[] };
  assert.equal(json.dryRun, true);
  assert.equal(json.revision, "rev_1");
  assert.equal(json.changes.length, 3);
});

test("a conflict refuses the deploy and calls nothing else", async () => {
  const root = project();
  const { api, sent } = routedApi({
    "GET /v2/sandboxes/sbx_1/diff": { ...DIFF, conflicts: [{ kind: "campaign", production_id: "c_1", reason: "edited in production" }] },
  });
  const result = await runLine(`${base(root)} --yes`, { api });
  assert.match(result.said("error").join(), /Production changed too/);
  assert.match(JSON.stringify(result.calls), /edited in production/);
  assert.equal(sent.length, 1);
});

test("deploy asks, then merges with the revision and git head, and moves the lock to production", async () => {
  const root = project();
  const { api, sent } = routedApi({ "GET /v2/sandboxes/sbx_1/diff": DIFF, "POST /v2/sandboxes/sbx_1/deploy": DEPLOYED });

  const declined: RendererCall[] = [];
  await runLine(`${base(root)}`, { api, interactive: true, renderer: confirming(declined, false) });
  assert.equal(sent.length, 1);
  assert.match(JSON.stringify(declined), /Nothing was deployed/);

  const git = (...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "feat/x");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  const head = git("rev-parse", "HEAD");

  const accepted: RendererCall[] = [];
  await runLine(`${base(root)}`, { api, interactive: true, renderer: confirming(accepted, true) });
  const post = sent.at(-1);
  assert.equal(post?.path, "/v2/sandboxes/sbx_1/deploy");
  const body = post?.body as { revision: string; source?: { commit: string; branch: string } };
  assert.equal(body.revision, "rev_1");
  assert.deepEqual(body.source, { commit: head, branch: "feat/x" });

  const lock = readLock(root);
  assert.deepEqual(lock.products, { pro: { id: "p_9", digest: "d1" } });
  assert.deepEqual(lock.campaigns, { welcome: { ios: { id: "c_9", audiences: { everyone: "a_9" }, digest: "d2" } } });
  assert.equal(lock.paywalls.onboarding?.ios?.paywallId, "9001");
  assert.ok(lock.sandboxes?.["feat/x"]);
  assert.match(JSON.stringify(accepted), /Deployed sandbox/);
});

test("without a terminal deploy needs --yes", async () => {
  const root = project();
  const { api, sent } = routedApi({ "GET /v2/sandboxes/sbx_1/diff": DIFF, "POST /v2/sandboxes/sbx_1/deploy": DEPLOYED });
  const result = await runLine(base(root), { api });
  assert.match(result.said("error").join(), /Pass --yes/);
  assert.equal(sent.length, 1);
  const json = await runLine(`${base(root)} --yes --json`, { api });
  const out = json.json as { deployed: boolean; moved: number; unmapped: string[] };
  assert.equal(out.deployed, true);
  assert.equal(out.moved, 3);
  assert.deepEqual(out.unmapped, []);
});

test("a stale revision is explained, and the lock is left alone", async () => {
  const root = project();
  const before = fs.readFileSync(`${root}/superwall.lock`, "utf8");
  const { api } = routedApi({
    "GET /v2/sandboxes/sbx_1/diff": DIFF,
    "POST /v2/sandboxes/sbx_1/deploy": new ApiError("POST", 409, '{"message":"stale"}'),
  });
  const result = await runLine(`${base(root)} --yes`, { api });
  assert.match(result.said("error").join(), /changed after the diff was read/);
  assert.equal(fs.readFileSync(`${root}/superwall.lock`, "utf8"), before);
  const other = routedApi({
    "GET /v2/sandboxes/sbx_1/diff": DIFF,
    "POST /v2/sandboxes/sbx_1/deploy": new ApiError("POST", 500, '{"message":"boom"}'),
  });
  assert.match((await runLine(`${base(root)} --yes`, { api: other.api })).said("error").join(), /boom/);
});

test("an empty diff deploys nothing", async () => {
  const root = project();
  const { api, sent } = routedApi({ "GET /v2/sandboxes/sbx_1/diff": { revision: "r", changes: [], conflicts: [] } });
  const result = await runLine(`${base(root)} --yes`, { api });
  assert.equal(sent.length, 1);
  assert.deepEqual(result.said("error"), []);
  const json = await runLine(`${base(root)} --yes --json`, { api });
  assert.equal((json.json as { deployed: boolean }).deployed, false);
});

test("deploy with no sandbox for the branch, or an unknown one, says so and calls nothing", async () => {
  const root = writeFakeFrameworkProject();
  roots.push(root);
  const { api, sent } = routedApi({});
  const none = await runLine(`deploy --dir ${root} --yes`, { api });
  assert.match(none.said("error").join(), /no sandbox for this git branch/);
  const named = await runLine(`deploy --dir ${root} --sandbox nope --yes`, { api });
  assert.match(named.said("error").join(), /no sandbox "nope"/);
  assert.equal(sent.length, 0);
});

test("production ids come from the diff, and the deploy's mapping wins", () => {
  const ids = productionIds(
    { revision: "r", conflicts: [], changes: [{ kind: "product", action: "update", id: "p", productionId: "old", summary: "" }] },
    { mapping: [{ kind: "product", id: "p", productionId: "new" }] },
  );
  assert.equal(ids.get("product:p"), "new");
});

test("a tracked item with no production id is reported, not guessed", () => {
  const lock = readLock(project());
  const move = moveToProduction(lock, SANDBOX, new Map([["product:p_s", "p_9"]]));
  assert.deepEqual(move.unmapped, ["campaign welcome (ios)", "paywall onboarding (ios)"]);
  assert.equal(move.moved, 1);
  assert.equal(lock.campaigns, undefined);
  const partial = moveToProduction(lock, SANDBOX, new Map([["campaign:c_s", "c_9"]]));
  assert.ok(partial.unmapped.includes("campaign welcome (ios)"));
});

test("renderDiff marks creates, updates and archives", () => {
  const lines = renderDiff({
    revision: "r",
    conflicts: [],
    changes: [
      { kind: "campaign", action: "archive", id: "1", summary: "" },
      { kind: "campaign", action: "create", id: "2", summary: "new" },
    ],
  });
  assert.deepEqual(lines, ["- campaign 1", "+ campaign 2: new"]);
});

test("moving onto the same production paywall keeps its unfinished-source marker, and drops it for a new one", () => {
  const lock = readLock(project());
  lock.paywalls.onboarding = { ios: { paywallId: "9001", snapshot: "abc", sourcePending: 4 } };
  moveToProduction(lock, SANDBOX, new Map([["paywall:5001", "9001"]]));
  assert.deepEqual(lock.paywalls.onboarding, { ios: { paywallId: "9001", sourcePending: 4 } });
  lock.paywalls.onboarding = { ios: { paywallId: "9002", sourcePending: 4 } };
  moveToProduction(lock, SANDBOX, new Map([["paywall:5001", "9001"]]));
  assert.deepEqual(lock.paywalls.onboarding, { ios: { paywallId: "9001" } });
});
