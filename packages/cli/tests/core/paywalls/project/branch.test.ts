import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { currentBranch, selectSandbox, SandboxSelectionError } from "@/core/paywalls/project/branch";
import type { LockFile, SandboxState } from "@/core/paywalls/project/lock";

const dirs: string[] = [];

function repo(branch?: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "superwall-branch-")));
  dirs.push(dir);
  if (branch !== undefined) execFileSync("git", ["init", "--quiet", "-b", branch], { cwd: dir });
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });

test("the current branch is read from git, from a nested directory too", async () => {
  const dir = repo("feat/onboarding");
  fs.mkdirSync(path.join(dir, "superwall"));
  assert.equal(await currentBranch(dir, {}), "feat/onboarding");
  assert.equal(await currentBranch(path.join(dir, "superwall"), {}), "feat/onboarding");
});

test("a detached HEAD has no branch unless CI names the pull request's", async () => {
  const dir = repo("main");
  git(dir, "commit", "--quiet", "--allow-empty", "-m", "x");
  git(dir, "checkout", "--quiet", "--detach");
  assert.equal(await currentBranch(dir, {}), undefined);
  assert.equal(await currentBranch(dir, { GITHUB_HEAD_REF: "feat/pricing" }), "feat/pricing");
  assert.equal(await currentBranch(dir, { GITHUB_HEAD_REF: "  " }), undefined);
});

test("outside a git repository there is no branch", async () => {
  assert.equal(await currentBranch(repo(), {}), undefined);
});

test("a broken git setup is an error, never \"no branch\"", async () => {
  const dir = repo("main");
  fs.writeFileSync(path.join(dir, ".git", "config"), "[core\n  broken");
  await assert.rejects(() => currentBranch(dir, {}));
});

const sandbox = (id: string): SandboxState => ({ id, projectId: "70", apps: {}, keys: {}, paywalls: {}, funnels: {} });

const lock = (sandboxes?: Record<string, SandboxState>): LockFile => ({
  version: 1,
  apps: { ios: "101" },
  paywalls: {},
  funnels: {},
  ...(sandboxes ? { sandboxes } : {}),
});

test("the branch's sandbox is selected, and a branch without one is production", () => {
  const withSandbox = lock({ "feat/onboarding": sandbox("sbx_1") });
  assert.deepEqual(selectSandbox(withSandbox, { branch: "feat/onboarding" }), {
    name: "feat/onboarding",
    sandbox: sandbox("sbx_1"),
  });
  assert.equal(selectSandbox(withSandbox, { branch: "main" }), undefined);
  assert.equal(selectSandbox(withSandbox, { branch: undefined }), undefined);
  assert.equal(selectSandbox(lock(), { branch: "feat/onboarding" }), undefined);
});

test("--sandbox wins over the branch, and names one superwall.lock has", () => {
  const both = lock({ "feat/onboarding": sandbox("sbx_1"), pricing: sandbox("sbx_2") });
  assert.equal(selectSandbox(both, { branch: "feat/onboarding", requested: "pricing" })?.sandbox.id, "sbx_2");
  assert.throws(() => selectSandbox(both, { branch: "main", requested: "nope" }), SandboxSelectionError);
  assert.throws(() => selectSandbox(lock(), { branch: undefined, requested: "nope" }), /no sandbox "nope"/);
});
