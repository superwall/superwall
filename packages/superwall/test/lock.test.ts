import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  branchLock,
  currentBranch,
  isScreenOrigin,
  LockError,
  originOf,
  parseLock,
  readBranchLock,
} from "../src/lock";

describe("lock origins", () => {
  it("tells a native screen origin from a dashboard paywall origin", () => {
    const lock = parseLock({
      version: 1,
      apps: {},
      paywalls: {},
      funnels: {},
      origins: {
        "paywall/rebuilt": { paywallId: "65920", url: "https://runtime.example/doc/abc" },
        "paywall/update-required": {
          path: "../App/UpdateRequiredView.swift",
          framework: "swiftui",
        },
      },
    });
    expect(lock).toBeDefined();
    if (!lock) return;
    const paywall = originOf(lock, "paywall", "rebuilt");
    const screen = originOf(lock, "paywall", "update-required");
    expect(paywall && isScreenOrigin(paywall)).toBe(false);
    expect(screen && isScreenOrigin(screen)).toBe(true);
    expect(originOf(lock, "funnel", "rebuilt")).toBeUndefined();
  });
});

const sandboxedLock = {
  version: 1,
  apps: { ios: "100" },
  paywalls: { main: { ios: { paywallId: "1" } } },
  funnels: { onboarding: { ios: { paywallId: "2" } } },
  sandboxes: {
    "feat/pricing": {
      id: "sbx_1",
      projectId: "900",
      apps: { ios: "200" },
      keys: { ios: "pk_sandbox" },
      paywalls: { main: { ios: { paywallId: "11" } } },
      funnels: {},
    },
  },
};

const scratch = (lock: unknown): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-lock-"));
  fs.writeFileSync(path.join(dir, "superwall.lock"), JSON.stringify(lock));
  return dir;
};

describe("lock sandboxes", () => {
  it("reads each sandbox's apps, keys and bindings, and refuses one with no id", () => {
    const lock = parseLock(sandboxedLock);
    expect(lock?.sandboxes).toEqual({
      "feat/pricing": {
        id: "sbx_1",
        apps: { ios: "200" },
        keys: { ios: "pk_sandbox" },
        paywalls: { main: { ios: { paywallId: "11" } } },
        funnels: {},
      },
    });
    expect(() => parseLock({ ...sandboxedLock, sandboxes: { broken: {} } })).toThrow(LockError);
  });

  it("on a branch with a sandbox, binds every surface to the sandbox's paywalls", () => {
    const lock = parseLock(sandboxedLock);
    if (!lock) throw new Error("unparsed");
    const { lock: view, sandbox } = branchLock(lock, "feat/pricing");
    expect(sandbox).toBe("feat/pricing");
    expect(view.apps).toEqual({ ios: "200" });
    expect(view.paywalls).toEqual({ main: { ios: { paywallId: "11" } } });
    expect(view.funnels).toEqual({});
  });

  it("reads a sandbox whose apps or keys are not objects as empty", () => {
    const lock = parseLock({
      ...sandboxedLock,
      sandboxes: { odd: { id: "9", apps: "x", keys: 3 } },
    });
    expect(lock?.sandboxes?.odd?.apps).toEqual({});
    expect(lock?.sandboxes?.odd?.keys).toEqual({});
  });

  it("refuses a sandbox entry that is not an object, also through readLock", () => {
    expect(() => parseLock({ ...sandboxedLock, sandboxes: { bad: "x" } })).toThrow(
      /damaged sandbox "bad"/,
    );
    expect(() => parseLock({ ...sandboxedLock, sandboxes: "x" })).toThrow(
      /damaged sandboxes section/,
    );
    const damaged = scratch({ ...sandboxedLock, sandboxes: { feature: { apps: { ios: "201" } } } });
    expect(() => readBranchLock(damaged, () => "feature")).toThrow(LockError);
  });

  it("never reads inherited properties as sandboxes", () => {
    const lock = parseLock(sandboxedLock);
    if (!lock) throw new Error("unparsed");
    expect(branchLock(lock, "constructor")).toEqual({ lock });
    expect(branchLock(lock, "toString")).toEqual({ lock });
  });

  it("on a branch without a sandbox, or on none, keeps production's bindings", () => {
    const lock = parseLock(sandboxedLock);
    if (!lock) throw new Error("unparsed");
    expect(branchLock(lock, "main")).toEqual({ lock });
    expect(branchLock(lock, undefined)).toEqual({ lock });
  });

  it("asks for the branch only when the lock has sandboxes", () => {
    const asked: string[] = [];
    const branchOf = (dir: string) => {
      asked.push(dir);
      return "feat/pricing";
    };
    const sandboxed = scratch(sandboxedLock);
    expect(readBranchLock(sandboxed, branchOf).paywalls.main?.ios?.paywallId).toBe("11");
    const plain = scratch({ ...sandboxedLock, sandboxes: undefined });
    expect(readBranchLock(plain, branchOf).paywalls.main?.ios?.paywallId).toBe("1");
    expect(asked).toEqual([sandboxed]);
  });
});

describe("currentBranch", () => {
  it("names the branch even when a tag shares its name", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-branch-"));
    execFileSync("git", ["init", "--quiet", "--initial-branch", "feat/test"], { cwd: dir });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "--allow-empty",
        "-m",
        "x",
        "--quiet",
      ],
      { cwd: dir },
    );
    execFileSync("git", ["tag", "feat/test"], { cwd: dir });
    expect(currentBranch(dir, {})).toBe("feat/test");
  });

  it("names the checked-out branch", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-branch-"));
    execFileSync("git", ["init", "--quiet", "--initial-branch", "feat/pricing"], { cwd: dir });
    expect(currentBranch(dir, {})).toBe("feat/pricing");
  });

  it("outside a repository, falls back to the CI branch, else none", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-nogit-"));
    expect(currentBranch(dir, { GITHUB_HEAD_REF: "feat/ci" })).toBe("feat/ci");
    expect(currentBranch(dir, { GITHUB_HEAD_REF: " " })).toBeUndefined();
    expect(currentBranch(dir, {})).toBeUndefined();
  });

  it("a broken git setup throws instead of reporting no branch", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-broken-"));
    execFileSync("git", ["init", "--quiet"], { cwd: dir });
    fs.writeFileSync(path.join(dir, ".git", "config"), "[core\n  broken");
    expect(() => currentBranch(dir, {})).toThrow();
  });

  it("on a detached head, falls back to the CI branch", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-detached-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
    git("init", "--quiet");
    git(
      "-c",
      "user.email=a@b.c",
      "-c",
      "user.name=t",
      "commit",
      "--allow-empty",
      "-m",
      "one",
      "--quiet",
    );
    git("checkout", "--detach", "--quiet");
    expect(currentBranch(dir, { GITHUB_HEAD_REF: "feat/ci" })).toBe("feat/ci");
  });
});
