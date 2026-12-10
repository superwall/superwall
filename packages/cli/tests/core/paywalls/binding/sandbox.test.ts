import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import type { SuperwallApi } from "@/core/api/client";
import { AppBindingError, resolveApps } from "@/core/paywalls/binding/apps";
import { resolveBinding } from "@/core/paywalls/binding/binding";
import { resolveRenames } from "@/core/paywalls/binding/renames";
import { sandboxFor, SandboxSelectionError } from "@/core/paywalls/project/branch";
import type { FrameworkSurface } from "@/core/paywalls/project/framework";
import {
  formatSharedLock,
  MissingSandboxError,
  readLock,
  readTarget,
  removeBinding,
  writeBinding,
  writeBindings,
  writeLock,
  writeSnapshot,
  type LockFile,
} from "@/core/paywalls/project/lock";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const production = (): LockFile => ({
  version: 1,
  apps: { ios: "100" },
  paywalls: { pro: { ios: { paywallId: "1" } } },
  funnels: {},
  sandboxes: {
    "feat/pricing": {
      id: "sbx_1",
      projectId: "900",
      apps: { ios: "200" },
      keys: { ios: "pk_sandbox" },
      paywalls: { pro: { ios: { paywallId: "11" } } },
      funnels: {},
    },
  },
});

function scaffold(lock: LockFile = production()): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-sandbox-bind-"));
  dirs.push(dir);
  writeLock(dir, lock);
  return dir;
}

const surface = (id: string): FrameworkSurface => ({
  kind: "paywall",
  id,
  dir: `/tmp/${id}`,
  configFile: `/tmp/${id}/config.ts`,
  routes: [],
});

const SANDBOX = "feat/pricing";

const productionOf = (dir: string) => {
  const { sandboxes: _, sources: __, ...rest } = readLock(dir);
  return rest;
};

test("a sandbox view carries the sandbox's apps and bindings and keeps the rest of the lock", () => {
  const dir = scaffold();
  const view = readTarget(dir, SANDBOX);
  assert.deepEqual(view.apps, { ios: "200" });
  assert.deepEqual(view.paywalls, { pro: { ios: { paywallId: "11" } } });
  assert.deepEqual(view.sandboxes, readLock(dir).sandboxes);
  assert.deepEqual(readTarget(dir, undefined), readLock(dir));
  assert.throws(() => readTarget(dir, "gone"), MissingSandboxError);
});

test("every binding write lands in the sandbox and leaves production as it was", () => {
  const dir = scaffold();
  const before = productionOf(dir);
  writeBinding(dir, "paywall", "trial", "ios", { paywallId: "12" }, SANDBOX);
  writeSnapshot(dir, "paywall", "trial", "ios", { snapshot: "abc", sourcePending: 3 }, SANDBOX);
  writeBindings(dir, "paywall", "annual", { ios: { paywallId: "13" } }, SANDBOX);
  assert.equal(removeBinding(dir, "paywall", "pro", SANDBOX), true);
  assert.equal(removeBinding(dir, "paywall", "pro", SANDBOX), false);

  assert.deepEqual(productionOf(dir), before);
  assert.deepEqual(readLock(dir).sandboxes?.[SANDBOX]?.paywalls, {
    trial: { ios: { paywallId: "12", snapshot: "abc", sourcePending: 3 } },
    annual: { ios: { paywallId: "13" } },
  });
  assert.throws(() => writeBinding(dir, "paywall", "x", "ios", { paywallId: "1" }, "gone"), MissingSandboxError);
});

test("the shared lock settles a sandbox binding whose source landed", () => {
  const lock = production();
  const sandbox = lock.sandboxes?.[SANDBOX];
  if (!sandbox) throw new Error("no sandbox");
  sandbox.paywalls.pro = { ios: { paywallId: "11", snapshot: "abc", sourcePending: 4 } };
  lock.paywalls.pro = { ios: { paywallId: "1", snapshot: "old", sourcePending: 2 } };
  const shared = JSON.parse(formatSharedLock(scaffold(lock), { kind: "paywall", id: "pro", paywallId: "11" }));
  assert.deepEqual(shared.sandboxes[SANDBOX].paywalls.pro, { ios: { paywallId: "11", snapshot: "abc" } });
  assert.deepEqual(shared.paywalls.pro, { ios: { paywallId: "1", snapshot: "old", sourcePending: 2 } });
});

test("the sandbox is the branch's, or the one asked for, and git is not asked when the lock has none", async () => {
  const dir = scaffold();
  const asked: string[] = [];
  const onBranch = (branch: string | undefined) => async (at: string) => {
    asked.push(at);
    return branch;
  };
  assert.equal(await sandboxFor(dir, undefined, onBranch(SANDBOX)), SANDBOX);
  assert.equal(await sandboxFor(dir, undefined, onBranch("main")), undefined);
  assert.equal(await sandboxFor(dir, SANDBOX, onBranch("main")), SANDBOX);
  await assert.rejects(sandboxFor(dir, "gone", onBranch("main")), SandboxSelectionError);
  assert.deepEqual(asked, [dir, dir]);

  const plain = scaffold({ ...production(), sandboxes: undefined });
  assert.equal(await sandboxFor(plain, undefined, onBranch(SANDBOX)), undefined);
  assert.equal(asked.length, 2);
});

const noApi = new Proxy({}, {
  get: () => () => {
    throw new Error("the API must not be called");
  },
}) as unknown as SuperwallApi;

test("in a sandbox the apps are the sandbox's own, never picked or written", async () => {
  const dir = scaffold();
  const before = readLock(dir);
  assert.deepEqual(await resolveApps({ api: noApi, superwallDir: dir, wanted: ["ios"], sandbox: SANDBOX }), { ios: "200" });
  assert.deepEqual(await resolveApps({ api: noApi, superwallDir: dir, sandbox: SANDBOX }), { ios: "200" });
  assert.deepEqual(readLock(dir), before);
  await assert.rejects(
    resolveApps({ api: noApi, superwallDir: dir, wanted: ["android"], sandbox: SANDBOX }),
    (error: unknown) => error instanceof AppBindingError && /no Android app/.test(error.message) && /sandbox delete feat\/pricing/.test(error.message),
  );
});

test("a sandbox with no apps is an error, not production", async () => {
  const lock = production();
  const sandbox = lock.sandboxes?.[SANDBOX];
  if (!sandbox) throw new Error("no sandbox");
  sandbox.apps = {};
  await assert.rejects(
    resolveApps({ api: noApi, superwallDir: scaffold(lock), sandbox: SANDBOX }),
    (error: unknown) => error instanceof AppBindingError && /holds no apps/.test(error.message),
  );
});

function paywallApi(paywalls: unknown[], posted: unknown[] = []): SuperwallApi {
  return {
    org: { id: undefined, name: undefined, count: 1 },
    list: async (apiPath: string) => {
      if (apiPath.startsWith("/v2/paywalls") && apiPath.includes("application_id=200")) {
        return apiPath.includes("archived=true") ? [] : paywalls;
      }
      throw new Error(`unexpected list ${apiPath}`);
    },
    post: async (apiPath: string, body: unknown) => {
      posted.push(body);
      if (apiPath === "/v2/paywalls") return { id: 21 };
      throw new Error(`unexpected post ${apiPath}`);
    },
  } as unknown as SuperwallApi;
}

const sandboxApp = { platform: "ios", applicationId: "200" };

test("a surface bound in the sandbox uses the sandbox's paywall", async () => {
  const dir = scaffold();
  const resolved = await resolveBinding({
    api: noApi,
    superwallDir: dir,
    surface: surface("pro"),
    app: sandboxApp,
    surfaces: [surface("pro")],
    sandbox: SANDBOX,
  });
  assert.deepEqual(resolved, { paywallId: "11", applicationId: "200", platform: "ios", source: "lock" });
});

test("the sandbox's copy of a paywall is adopted without asking, into the sandbox", async () => {
  const dir = scaffold();
  const before = productionOf(dir);
  const copy = { id: "31", identifier: "trial", metadata: { headless: "true", headlessSurface: "trial" } };
  const resolved = await resolveBinding({
    api: paywallApi([copy]),
    superwallDir: dir,
    surface: surface("trial"),
    app: sandboxApp,
    surfaces: [surface("pro"), surface("trial")],
    sandbox: SANDBOX,
  });
  assert.equal(resolved.source, "matched");
  assert.deepEqual(readLock(dir).sandboxes?.[SANDBOX]?.paywalls.trial, { ios: { paywallId: "31" } });
  assert.deepEqual(productionOf(dir), before);
});

test("a new surface is created in the sandbox's app and bound only there", async () => {
  const dir = scaffold();
  const before = productionOf(dir);
  const posted: unknown[] = [];
  const resolved = await resolveBinding({
    api: paywallApi([], posted),
    superwallDir: dir,
    surface: surface("annual"),
    app: sandboxApp,
    surfaces: [surface("pro"), surface("annual")],
    sandbox: SANDBOX,
  });
  assert.equal(resolved.source, "created");
  assert.equal((posted[0] as { application_id?: unknown }).application_id, "200");
  assert.deepEqual(readLock(dir).sandboxes?.[SANDBOX]?.paywalls.annual, { ios: { paywallId: "21" } });
  assert.deepEqual(productionOf(dir), before);
});

test("a rename in a sandbox moves the sandbox's binding and leaves production's", async () => {
  const dir = scaffold();
  const before = productionOf(dir);
  const result = await resolveRenames({
    superwallDir: dir,
    surfaces: [surface("pro-plus")],
    declared: [{ from: "pro", to: "pro-plus" }],
    sandbox: SANDBOX,
  });
  assert.deepEqual(result.renamed.map((pair) => [pair.from, pair.to]), [["pro", "pro-plus"]]);
  assert.deepEqual(readLock(dir).sandboxes?.[SANDBOX]?.paywalls, { "pro-plus": { ios: { paywallId: "11" } } });
  assert.deepEqual(productionOf(dir), before);
});

test("a stale sandbox binding the user drops is removed from the sandbox only", async () => {
  const dir = scaffold();
  const before = productionOf(dir);
  const result = await resolveRenames({
    superwallDir: dir,
    surfaces: [],
    chooseStale: async () => "remove",
    sandbox: SANDBOX,
  });
  assert.deepEqual(result.dropped.map((orphan) => orphan.id), ["pro"]);
  assert.deepEqual(readLock(dir).sandboxes?.[SANDBOX]?.paywalls, {});
  assert.deepEqual(productionOf(dir), before);
});
