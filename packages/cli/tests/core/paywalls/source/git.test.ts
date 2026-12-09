import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import {
  assertSupportedGit,
  configParameter,
  gitEnv,
  GitTooOldError,
  gitReason,
  isSupportedGitVersion,
  materializeSourceTree,
  parseGitVersion,
  pullSourceTree,
  pushSourceTree,
  removeTempClone,
  selectGit,
  SourceConflictError,
  SourceDivergedError,
} from "@/core/paywalls/source/git";
import type { SourceFile } from "@/core/paywalls/source/source";
import { SourceLockUnreadableError } from "@/core/paywalls/source/scope";
import { formatLock, type LockFile, type SurfaceBindings } from "@/core/paywalls/project/lock";
import { ui } from "@/ui";

const dirs: string[] = [];

const temp = (prefix: string): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

function bareRepo(branch = "main"): { remote: string; dir: string } {
  const dir = temp("superwall-bare-");
  execFileSync("git", ["init", "--bare", "--initial-branch", branch, dir]);
  return { remote: `file://${dir}`, dir };
}

const access = (remote: string, branch = "main") => ({
  repo: "org1-app42",
  remote,
  branch,
  token: "art_v1_deadbeefcafebabe?expires=1790000000",
  tokenId: "tok_1",
});

const file = (relative: string, content: string | Buffer): SourceFile => ({
  path: relative,
  content: typeof content === "string" ? Buffer.from(content) : content,
});

const message = {
  kind: "paywall" as const,
  surface: "plus-upgrade",
  version: 7,
  paywallId: "208540",
  applicationId: "42",
  framework: "0.4.2",
};

const show = (repo: string, ref: string): string =>
  execFileSync("git", ["--git-dir", repo, "show", ref], { encoding: "utf8" });

const treeFiles = (repo: string, branch = "main"): string[] =>
  execFileSync("git", ["--git-dir", repo, "ls-tree", "-r", "--name-only", branch], {
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean)
    .sort();

const scopeA = { kind: "paywall" as const, id: "a" };

const messageFor = (surface: string, version = 7) => ({ ...message, surface, version });

const bound = (paywallId: string): SurfaceBindings => ({ ios: { paywallId, snapshot: `snap-${paywallId}` } });

const lockWith = (paywalls: Record<string, SurfaceBindings>) =>
  file("superwall.lock", formatLock({ version: 1, apps: { ios: "42" }, paywalls, funnels: {} }));

const blob = (repo: string, relative: string, branch = "main"): string =>
  execFileSync("git", ["--git-dir", repo, "show", `${branch}:${relative}`], { encoding: "utf8" });

const headOf = (repo: string, branch = "main"): string =>
  execFileSync("git", ["--git-dir", repo, "rev-parse", branch], { encoding: "utf8" }).trim();

function seed(repo: { remote: string }, files: readonly SourceFile[]): string {
  const work = temp("superwall-seed-");
  execFileSync("git", ["clone", "--quiet", repo.remote, work], { stdio: "ignore" });
  for (const entry of files) {
    fs.mkdirSync(path.dirname(path.join(work, entry.path)), { recursive: true });
    fs.writeFileSync(path.join(work, entry.path), entry.content);
  }
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", work, "-c", "user.name=Teammate", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
      encoding: "utf8",
    });
  git("add", "-A");
  git("commit", "--quiet", "-m", "teammate");
  git("push", "--quiet", "origin", "HEAD:main");
  return git("rev-parse", "HEAD").trim();
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("git is found in this environment, with the path PATH resolves and a parsed version", async () => {
  const install = await selectGit();
  assert.ok(install);
  assert.equal(install.path, execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim());
  assert.match(install.version ?? "", /^\d+\.\d+/);
});

test("pushes a fresh tree into an empty repo and reports it committed", async () => {
  const repo = bareRepo();

  const result = await pushSourceTree({
    access: access(repo.remote),
    files: [file("config.ts", "export default {};\n"), file("paywalls/a/app/index.tsx", "x\n")],
    message: messageFor("a"),
  });

  assert.equal(result.status, "committed");
  assert.match(result.commitSha, /^[a-f0-9]{40}$/);
  assert.deepEqual(treeFiles(repo.dir), ["config.ts", "paywalls/a/app/index.tsx"]);
});

function spanishGit(): string {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = temp("superwall-es-git-");
  const shim = path.join(bin, "git");
  fs.writeFileSync(
    shim,
    [
      "#!/bin/sh",
      `if [ "$LC_ALL" = "C" ]; then exec "${real}" "$@"; fi`,
      `err=$(mktemp)`,
      `"${real}" "$@" 2>"$err"`,
      "status=$?",
      `sed 's/Remote branch \\(.*\\) not found in upstream \\(.*\\)/Rama remota \\1 no encontrada en upstream \\2/' "$err" >&2`,
      `rm -f "$err"`,
      "exit $status",
      "",
    ].join("\n"),
  );
  fs.chmodSync(shim, 0o755);
  return bin;
}

test("pushes into an empty repo when the machine's git answers in Spanish", async () => {
  const repo = bareRepo();
  const bin = spanishGit();
  const saved = { PATH: process.env.PATH, LC_ALL: process.env.LC_ALL };
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH ?? ""}`;
  process.env.LC_ALL = "es_ES.UTF-8";
  try {
    assert.throws(
      () =>
        execFileSync(
          "git",
          ["clone", "--quiet", "--branch", "main", repo.remote, path.join(bin, "probe")],
          {
            stdio: "pipe",
          },
        ),
      (error: unknown) =>
        /Rama remota main no encontrada/.test(String(Reflect.get(error as object, "stderr"))),
    );

    const result = await pushSourceTree({
      access: access(repo.remote),
      files: [file("config.ts", "export default {};\n")],
      message: messageFor("a"),
    });

    assert.equal(result.status, "committed");
    assert.deepEqual(treeFiles(repo.dir), ["config.ts"]);
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.LC_ALL === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = saved.LC_ALL;
  }
});

test("the commit carries the platform's message and the Superwall identity", async () => {
  const repo = bareRepo();

  await pushSourceTree({
    access: access(repo.remote),
    files: [file("config.ts", "x\n")],
    message: { ...message, snapshotSha: "a".repeat(64), cli: "1.0.0", note: "Ship it" },
  });

  const shown = show(repo.dir, "main");
  assert.match(shown, /Author: Superwall <publish@superwall\.com>/);
  assert.match(shown, /publish paywall\/plus-upgrade v7/);
  assert.match(shown, /\n {4}Ship it\n/);
  assert.match(shown, /Superwall-Snapshot: a{64}/);
  assert.match(shown, /Superwall-Cli: 1\.0\.0/);
});

test("an identical tree pushed again is unchanged, at the same sha", async () => {
  const repo = bareRepo();
  const files = [file("config.ts", "export default {};\n")];

  const first = await pushSourceTree({
    access: access(repo.remote),
    files,
    message,
  });
  const second = await pushSourceTree({
    access: access(repo.remote),
    files,
    message: { ...message, version: 8 },
  });

  assert.equal(first.status, "committed");
  assert.equal(second.status, "unchanged");
  assert.equal(second.commitSha, first.commitSha);
});

test("a changed file makes a new commit on top of the old one", async () => {
  const repo = bareRepo();

  const first = await pushSourceTree({
    access: access(repo.remote),
    files: [file("config.ts", "one\n")],
    message,
  });
  const second = await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [file("config.ts", "two\n")],
    message: { ...message, version: 8 },
  });

  assert.equal(second.status, "committed");
  assert.notEqual(second.commitSha, first.commitSha);
  const log = execFileSync("git", ["--git-dir", repo.dir, "log", "--oneline"], {
    encoding: "utf8",
  });
  assert.equal(log.trim().split("\n").length, 2);
});

test("deleting a source file removes it from the repo", async () => {
  const repo = bareRepo();
  const first = await pushSourceTree({
    access: access(repo.remote),
    files: [file("keep.ts", "a\n"), file("gone.ts", "b\n")],
    message,
  });

  await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [file("keep.ts", "a\n")],
    message: { ...message, version: 8 },
  });

  assert.deepEqual(treeFiles(repo.dir), ["keep.ts"]);
});

test("a large binary is committed verbatim, not summarized", async () => {
  const repo = bareRepo();
  const bytes = Buffer.alloc(300 * 1024, 7);

  await pushSourceTree({
    access: access(repo.remote),
    files: [file("assets/hero.mp4", bytes)],
    message,
  });

  assert.deepEqual(treeFiles(repo.dir), ["assets/hero.mp4"]);
  const committed = execFileSync(
    "git",
    ["--git-dir", repo.dir, "cat-file", "blob", "main:assets/hero.mp4"],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  assert.equal(committed.byteLength, bytes.byteLength);
  assert.deepEqual(createHash("sha256").update(committed).digest("hex"), createHash("sha256").update(bytes).digest("hex"));
});

test("the tree is exactly the collected files — nothing generated joins them", async () => {
  const repo = bareRepo();

  await pushSourceTree({
    access: access(repo.remote),
    files: [file("a.ts", "1\n"), file("nested/b.png", Buffer.from([1, 2, 3]))],
    message,
  });

  assert.deepEqual(treeFiles(repo.dir), ["a.ts", "nested/b.png"]);
});

test("an unreachable remote fails without ever echoing the token", async () => {
  const missing = path.join(temp("superwall-missing-"), "nope.git");

  const error = await pushSourceTree({
    access: access(`file://${missing}`),
    files: [file("config.ts", "x\n")],
    message,
  }).then(
    () => undefined,
    (thrown: unknown) => (thrown instanceof Error ? thrown.message : String(thrown)),
  );

  assert.ok(error);
  assert.ok(!error.includes("deadbeefcafebabe"), `token leaked into: ${error}`);
  assert.ok(!error.includes("art_v1_"), `token leaked into: ${error}`);
  assert.ok(!error.includes("Command failed:"), `command dump leaked into: ${error}`);
  assert.equal(error.split("\n").length, 1, `expected one line, got: ${error}`);
  assert.match(error, /^git clone failed: /);
});

test("git's own reason survives; the command dump and the fatal prefix do not", () => {
  assert.equal(
    gitReason("Cloning into '/tmp/x'...\nfatal: repository 'file:///nope' does not exist\n"),
    "repository 'file:///nope' does not exist",
  );
  assert.equal(
    gitReason("Command failed: git push origin HEAD:main\nerror: failed to push some refs\n"),
    "failed to push some refs",
  );
});

test("a reasonless failure still says something rather than nothing", () => {
  assert.equal(gitReason(""), "git reported no reason.");
  assert.equal(gitReason("Command failed: git clone x"), "git reported no reason.");
  assert.equal(gitReason("something odd happened"), "something odd happened");
});

test("materializing twice from the same files is byte-stable", () => {
  const dir = temp("superwall-tree-");
  fs.mkdirSync(path.join(dir, ".git"));
  fs.writeFileSync(path.join(dir, ".git", "keep"), "sentinel");

  const files = [file("a.ts", "1\n"), file("nested/b.ts", "2\n")];
  materializeSourceTree(dir, files, scopeA);

  fs.writeFileSync(path.join(dir, "stale.ts"), "remove me");
  materializeSourceTree(dir, files, scopeA);

  assert.equal(fs.existsSync(path.join(dir, "stale.ts")), false);
  assert.equal(fs.readFileSync(path.join(dir, ".git", "keep"), "utf8"), "sentinel");
  assert.deepEqual(fs.readdirSync(dir).sort(), [".git", "a.ts", "nested"]);
});

test("selectGit finds nothing when no git binary is on PATH", async () => {
  const savedPath = process.env.PATH;
  process.env.PATH = temp("superwall-empty-path-");
  try {
    assert.equal(await selectGit(), undefined);
  } finally {
    process.env.PATH = savedPath;
  }
});

test("with no sync point, a remote that already differs is refused, naming the files, and nothing lands", async () => {
  const repo = bareRepo();
  const theirs = await pushSourceTree({
    access: access(repo.remote),
    files: [file("config.ts", "theirs\n"), ...Array.from({ length: 6 }, (_, i) => file(`f${i}.ts`, "x\n"))],
    message,
  });

  const error = await pushSourceTree({
    access: access(repo.remote),
    files: [file("config.ts", "mine\n"), ...Array.from({ length: 6 }, (_, i) => file(`f${i}.ts`, "y\n"))],
    message: { ...message, version: 8 },
  }).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

  assert.ok(error instanceof SourceDivergedError);
  assert.deepEqual([...error.files].sort(), ["config.ts", "f0.ts", "f1.ts", "f2.ts", "f3.ts", "f4.ts", "f5.ts"]);
  assert.match(error.message, /config\.ts, f0\.ts, f1\.ts, f2\.ts, f3\.ts and 2 more/);
  assert.match(error.message, /--overwrite-source/);
  assert.equal(execFileSync("git", ["--git-dir", repo.dir, "rev-parse", "main"], { encoding: "utf8" }).trim(), theirs.commitSha);
});

test("with no sync point, a remote that already matches is adopted as the base", async () => {
  const repo = bareRepo();
  const files = [file("config.ts", "same\n")];
  const first = await pushSourceTree({ access: access(repo.remote), files, message });

  const second = await pushSourceTree({ access: access(repo.remote), files, message: { ...message, version: 8 } });

  assert.equal(second.status, "unchanged");
  assert.equal(second.syncedTo, first.commitSha);
});

test("a sync point the remote never had is no sync point at all", async () => {
  const repo = bareRepo();
  await pushSourceTree({ access: access(repo.remote), files: [file("config.ts", "theirs\n")], message });

  await assert.rejects(
    pushSourceTree({
      access: access(repo.remote),
      base: "f".repeat(40),
      files: [file("config.ts", "mine\n")],
      message: { ...message, version: 8 },
    }),
    SourceDivergedError,
  );
});

test("overwrite replaces the pushed paywall on top of the remote's history, ignoring the sync point", async () => {
  const repo = bareRepo();
  const theirs = await pushSourceTree({
    access: access(repo.remote),
    files: [file("paywalls/plus-upgrade/old.ts", "t\n"), file("theirs.ts", "t\n")],
    message,
  });

  const result = await pushSourceTree({
    access: access(repo.remote),
    base: "f".repeat(40),
    overwrite: true,
    files: [file("mine.ts", "m\n")],
    message: { ...message, version: 8 },
  });

  assert.equal(result.status, "committed");
  assert.deepEqual(treeFiles(repo.dir), ["mine.ts", "theirs.ts"]);
  const parent = execFileSync("git", ["--git-dir", repo.dir, "rev-parse", "main^1"], { encoding: "utf8" }).trim();
  assert.equal(parent, theirs.commitSha, "history is kept, never force-pushed away");
  assert.equal(result.syncedTo, headOf(repo.dir, "main^2"), "the sync point is this project's own tree");
  assert.deepEqual(treeFiles(repo.dir, result.syncedTo ?? ""), ["mine.ts"]);
});

test("a conflict names what to do with the commands that exist", () => {
  const error = new SourceConflictError(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"]);

  assert.match(error.message, /a\.ts, b\.ts, c\.ts, d\.ts, e\.ts and 1 more/);
  assert.match(error.message, /superwall pull/);
  assert.match(error.message, /--overwrite-source/);
});

test("a diverged source points at superwall pull before the overwrite", () => {
  const error = new SourceDivergedError(["paywalls/a/index.tsx"]);

  assert.match(error.message, /paywalls\/a\/index\.tsx/);
  assert.match(error.message, /Run `superwall pull`.*--overwrite-source/);
});

test("the user's git hooks, signing and line-ending settings never touch the source push", async () => {
  const repo = bareRepo();
  const home = temp("superwall-git-home-");
  const hooks = temp("superwall-git-hooks-");
  const marker = path.join(home, "hook-ran");
  fs.writeFileSync(path.join(hooks, "pre-commit"), `#!/bin/sh\ntouch ${marker}\nexit 1\n`, { mode: 0o755 });
  fs.writeFileSync(
    path.join(home, ".gitconfig"),
    `[core]\n  hooksPath = ${hooks}\n  autocrlf = true\n[commit]\n  gpgsign = true\n[gpg]\n  program = false\n`,
  );
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.HOME = home;
  delete process.env.XDG_CONFIG_HOME;

  try {
    const result = await pushSourceTree({
      access: access(repo.remote),
      files: [file("config.ts", "one\r\ntwo\n")],
      message,
    });
    assert.equal(result.status, "committed");
  } finally {
    process.env.HOME = saved.HOME;
    if (saved.XDG_CONFIG_HOME !== undefined) process.env.XDG_CONFIG_HOME = saved.XDG_CONFIG_HOME;
  }

  assert.equal(fs.existsSync(marker), false);
  const committed = execFileSync("git", ["--git-dir", repo.dir, "cat-file", "blob", "main:config.ts"], { encoding: "utf8" });
  assert.equal(committed, "one\r\ntwo\n");
});

test("a git repository named by the caller's environment is never the one written to", async () => {
  const repo = bareRepo();
  const decoy = temp("superwall-decoy-");
  execFileSync("git", ["init", "--quiet", decoy]);
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(decoy, ".git");

  try {
    await pushSourceTree({ access: access(repo.remote), files: [file("config.ts", "x\n")], message });
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }

  assert.deepEqual(treeFiles(repo.dir), ["config.ts"]);
  assert.throws(() => execFileSync("git", ["-C", decoy, "rev-parse", "HEAD"], { stdio: "ignore" }));
});

test("a remote that serves partial clones still checks out, commits and pushes on top", async () => {
  const repo = bareRepo();
  execFileSync("git", ["--git-dir", repo.dir, "config", "uploadpack.allowFilter", "true"]);
  const first = await pushSourceTree({ access: access(repo.remote), files: [file("config.ts", "one\n")], message });

  const second = await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [file("config.ts", "two\n")],
    message: { ...message, version: 8 },
  });

  assert.equal(second.status, "committed");
  assert.equal(execFileSync("git", ["--git-dir", repo.dir, "show", "main:config.ts"], { encoding: "utf8" }), "two\n");
});

test("with no sync point, publishing one paywall onto a repo holding a teammate's paywall lands and keeps theirs", async () => {
  const repo = bareRepo();
  const shared = file("package.json", "{}\n");
  seed(repo, [shared, file("paywalls/b/app/index.tsx", "b by a teammate\n"), lockWith({ b: bound("2") })]);

  const result = await pushSourceTree({
    access: access(repo.remote),
    files: [shared, file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("1") })],
    message: messageFor("a", 8),
  });

  assert.equal(result.status, "committed");
  assert.equal(result.syncedTo, headOf(repo.dir, "main^2"), "the sync point is this project's own tree");
  assert.deepEqual(treeFiles(repo.dir, result.syncedTo ?? ""), ["package.json", "paywalls/a/app/index.tsx", "superwall.lock"]);
  assert.deepEqual(treeFiles(repo.dir), ["package.json", "paywalls/a/app/index.tsx", "paywalls/b/app/index.tsx", "superwall.lock"]);
  assert.equal(blob(repo.dir, "paywalls/b/app/index.tsx"), "b by a teammate\n");
  const lock = JSON.parse(blob(repo.dir, "superwall.lock"));
  assert.deepEqual(Object.keys(lock.paywalls).sort(), ["a", "b"]);
  assert.equal(lock.paywalls.b.ios.paywallId, "2");
});

test("with no sync point, another paywall's file turned folder locally never blocks the push", async () => {
  const repo = bareRepo();
  const shared = file("package.json", "{}\n");
  seed(repo, [shared, file("paywalls/b/theme", "file in the repo\n"), lockWith({ b: bound("2") })]);

  const result = await pushSourceTree({
    access: access(repo.remote),
    files: [
      shared,
      file("paywalls/a/app/index.tsx", "a\n"),
      file("paywalls/b/theme/colors.ts", "folder locally\n"),
      lockWith({ a: bound("1"), b: bound("2") }),
    ],
    message: messageFor("a", 8),
  });

  assert.equal(result.status, "committed");
  assert.equal(blob(repo.dir, "paywalls/b/theme"), "file in the repo\n");
  assert.equal(blob(repo.dir, "paywalls/a/app/index.tsx"), "a\n");
});

test("with no sync point, a different copy of the pushed paywall is refused, naming only its files", async () => {
  const repo = bareRepo();
  const theirs = seed(repo, [
    file("paywalls/a/app/index.tsx", "theirs\n"),
    file("paywalls/a/config.ts", "same\n"),
    file("paywalls/b/app/index.tsx", "b\n"),
    file("superwall.d.ts", "theirs\n"),
    lockWith({ a: bound("1"), b: bound("2") }),
  ]);

  const error = await pushSourceTree({
    access: access(repo.remote),
    files: [
      file("paywalls/a/app/index.tsx", "mine\n"),
      file("paywalls/a/config.ts", "same\n"),
      file("superwall.d.ts", "mine\n"),
      lockWith({ a: { ios: { paywallId: "1", snapshot: "other" } } }),
    ],
    message: messageFor("a", 8),
  }).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

  assert.ok(error instanceof SourceDivergedError);
  assert.deepEqual(error.files, ["paywalls/a/app/index.tsx"]);
  assert.equal(headOf(repo.dir), theirs);
});

test("with no sync point, a shared file that differs is refused, and a file the repo lacks is not", async () => {
  const repo = bareRepo();
  await pushSourceTree({
    access: access(repo.remote),
    files: [file("package.json", "theirs\n"), file("components/button.tsx", "kept\n")],
    message: messageFor("b"),
  });

  await assert.rejects(
    pushSourceTree({
      access: access(repo.remote),
      files: [file("package.json", "mine\n"), file("components/button.tsx", "kept\n"), file("components/new.tsx", "new\n")],
      message: messageFor("a", 8),
    }),
    (error: unknown) => error instanceof SourceDivergedError && error.files.join() === "package.json",
  );
});

test("with no sync point, a teammate's paywall this checkout lacks or has stale is never touched", async () => {
  const repo = bareRepo();
  seed(repo, [file("paywalls/b/app/index.tsx", "b v3\n"), file("funnels/onboarding/config.ts", "f\n")]);

  await pushSourceTree({
    access: access(repo.remote),
    files: [file("paywalls/a/app/index.tsx", "a\n"), file("paywalls/b/app/index.tsx", "b v1\n")],
    message: messageFor("a", 8),
  });

  assert.deepEqual(treeFiles(repo.dir), ["funnels/onboarding/config.ts", "paywalls/a/app/index.tsx", "paywalls/b/app/index.tsx"]);
  assert.equal(blob(repo.dir, "paywalls/b/app/index.tsx"), "b v3\n");
});

test("with a sync point, a stale copy of another paywall never reverts a teammate's newer push", async () => {
  const repo = bareRepo();
  const first = await pushSourceTree({
    access: access(repo.remote),
    files: [file("paywalls/a/app/index.tsx", "a1\n"), file("paywalls/b/app/index.tsx", "b1\n")],
    message: messageFor("a"),
  });
  await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [file("paywalls/a/app/index.tsx", "a1\n"), file("paywalls/b/app/index.tsx", "b2\n")],
    message: messageFor("b", 8),
  });

  await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [file("paywalls/a/app/index.tsx", "a2\n")],
    message: messageFor("a", 9),
  });

  assert.equal(blob(repo.dir, "paywalls/a/app/index.tsx"), "a2\n");
  assert.equal(blob(repo.dir, "paywalls/b/app/index.tsx"), "b2\n");
});

test("overwrite replaces only the pushed paywall and the shared files, keeping every other surface", async () => {
  const repo = bareRepo();
  seed(repo, [
    file("package.json", "theirs\n"),
    file("paywalls/a/app/index.tsx", "theirs a\n"),
    file("paywalls/a/app/extra.tsx", "theirs only\n"),
    file("paywalls/b/app/index.tsx", "b\n"),
    file("funnels/f/config.ts", "f\n"),
    lockWith({ a: bound("1"), b: bound("2") }),
  ]);

  seed(repo, [file("components/teammate.tsx", "theirs\n")]);

  const result = await pushSourceTree({
    access: access(repo.remote),
    overwrite: true,
    files: [file("package.json", "mine\n"), file("paywalls/a/app/index.tsx", "mine a\n"), lockWith({ a: bound("9") })],
    message: messageFor("a", 8),
  });

  assert.equal(result.status, "committed");
  assert.deepEqual(treeFiles(repo.dir), [
    "components/teammate.tsx",
    "funnels/f/config.ts",
    "package.json",
    "paywalls/a/app/index.tsx",
    "paywalls/b/app/index.tsx",
    "superwall.lock",
  ]);
  assert.equal(blob(repo.dir, "package.json"), "mine\n");
  assert.equal(blob(repo.dir, "paywalls/a/app/index.tsx"), "mine a\n");
  const lock = JSON.parse(blob(repo.dir, "superwall.lock"));
  assert.equal(lock.paywalls.a.ios.paywallId, "9");
  assert.equal(lock.paywalls.b.ios.paywallId, "2");
});

test("a merge that conflicts only in the lock and the generated types resolves itself", async () => {
  const repo = bareRepo();
  const first = await pushSourceTree({
    access: access(repo.remote),
    files: [file("superwall.d.ts", "base\n"), lockWith({ a: bound("1"), b: bound("2") })],
    message: messageFor("a"),
  });
  await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [
      file("paywalls/a/app/index.tsx", "a\n"),
      file("superwall.d.ts", "alice\n"),
      lockWith({ a: { ios: { paywallId: "1", snapshot: "alice" } }, b: bound("2") }),
    ],
    message: messageFor("a", 8),
  });

  const result = await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [
      file("paywalls/b/app/index.tsx", "b\n"),
      file("superwall.d.ts", "bob\n"),
      lockWith({ a: bound("1"), b: { ios: { paywallId: "2", snapshot: "bob" } } }),
    ],
    message: messageFor("b", 9),
  });

  assert.equal(result.status, "committed");
  assert.deepEqual(treeFiles(repo.dir), ["paywalls/a/app/index.tsx", "paywalls/b/app/index.tsx", "superwall.d.ts", "superwall.lock"]);
  assert.equal(blob(repo.dir, "superwall.d.ts"), "bob\n");
  const lock = JSON.parse(blob(repo.dir, "superwall.lock"));
  assert.equal(lock.paywalls.a.ios.snapshot, "alice");
  assert.equal(lock.paywalls.b.ios.snapshot, "bob");
  const parents = execFileSync("git", ["--git-dir", repo.dir, "rev-list", "--parents", "-n", "1", "main"], { encoding: "utf8" })
    .trim()
    .split(" ");
  assert.equal(parents.length, 3, "the result is a merge of both publishes");
});

test("a merge that conflicts in the lock and in a real file is still refused, naming only the real file", async () => {
  const repo = bareRepo();
  const first = await pushSourceTree({
    access: access(repo.remote),
    files: [file("package.json", "base\n"), lockWith({ a: bound("1"), b: bound("2") })],
    message: messageFor("a"),
  });
  const alice = await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [file("package.json", "alice\n"), lockWith({ a: { ios: { paywallId: "1", snapshot: "alice" } }, b: bound("2") })],
    message: messageFor("a", 8),
  });

  await assert.rejects(
    pushSourceTree({
      access: access(repo.remote),
      base: first.syncedTo,
      files: [file("package.json", "bob\n"), lockWith({ a: bound("1"), b: { ios: { paywallId: "2", snapshot: "bob" } } })],
      message: messageFor("b", 9),
    }),
    (error: unknown) => error instanceof SourceConflictError && error.files.join() === "package.json",
  );
  assert.equal(headOf(repo.dir), alice.commitSha);
});

test("materializing keeps other surfaces' directories and replaces only the pushed one", () => {
  const dir = temp("superwall-tree-");
  fs.mkdirSync(path.join(dir, ".git"));
  for (const [relative, content] of [
    ["paywalls/a/app/index.tsx", "old a"],
    ["paywalls/a/gone.ts", "gone"],
    ["paywalls/b/app/index.tsx", "b"],
    ["paywalls/stray.ts", "stray"],
    ["funnels/a/config.ts", "funnel a"],
    ["root.ts", "root"],
  ] as const) {
    fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
    fs.writeFileSync(path.join(dir, relative), content);
  }

  materializeSourceTree(dir, [file("paywalls/a/app/index.tsx", "new a"), file("paywalls/b/app/index.tsx", "stale b")], scopeA);

  const read = (relative: string) => fs.readFileSync(path.join(dir, relative), "utf8");
  assert.equal(read("paywalls/a/app/index.tsx"), "new a");
  assert.equal(fs.existsSync(path.join(dir, "paywalls/a/gone.ts")), false);
  assert.equal(read("paywalls/b/app/index.tsx"), "b");
  assert.equal(fs.existsSync(path.join(dir, "paywalls/stray.ts")), false);
  assert.equal(read("funnels/a/config.ts"), "funnel a");
  assert.equal(fs.existsSync(path.join(dir, "root.ts")), false);
});

test("a push without a lock or types file of its own keeps the ones the repo already has", () => {
  const dir = temp("superwall-tree-");
  fs.mkdirSync(path.join(dir, ".git"));
  fs.writeFileSync(path.join(dir, "superwall.lock"), "theirs\n");
  fs.writeFileSync(path.join(dir, "superwall.d.ts"), "theirs types\n");

  materializeSourceTree(dir, [file("config.ts", "x")], scopeA);

  assert.equal(fs.readFileSync(path.join(dir, "superwall.lock"), "utf8"), "theirs\n");
  assert.equal(fs.readFileSync(path.join(dir, "superwall.d.ts"), "utf8"), "theirs types\n");
});

test("with no sync point, a shared file this checkout lacks stays in the repo and never refuses", async () => {
  const repo = bareRepo();
  seed(repo, [file("components/teammate.tsx", "theirs\n"), file("paywalls/b/app/index.tsx", "b\n")]);

  const result = await pushSourceTree({
    access: access(repo.remote),
    files: [file("paywalls/a/app/index.tsx", "a\n")],
    message: messageFor("a", 8),
  });

  assert.equal(result.status, "committed");
  assert.deepEqual(treeFiles(repo.dir), ["components/teammate.tsx", "paywalls/a/app/index.tsx", "paywalls/b/app/index.tsx"]);
});

test("materializing on the remote keeps shared files and clears a path whose type changed", () => {
  const dir = temp("superwall-tree-");
  fs.mkdirSync(path.join(dir, ".git"));
  for (const [relative, content] of [
    ["components/teammate.tsx", "theirs"],
    ["paywalls/readme.md", "readme"],
    ["paywalls/a/gone.ts", "gone"],
    ["theme", "a file"],
    ["config", "a file"],
  ] as const) {
    fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
    fs.writeFileSync(path.join(dir, relative), content);
  }
  fs.mkdirSync(path.join(dir, "assets/logo.png"), { recursive: true });

  materializeSourceTree(
    dir,
    [file("paywalls/a/app/index.tsx", "a"), file("theme/colors.ts", "c"), file("assets/logo.png", "png")],
    scopeA,
    { onRemote: true },
  );

  const read = (relative: string) => fs.readFileSync(path.join(dir, relative), "utf8");
  assert.equal(read("components/teammate.tsx"), "theirs");
  assert.equal(read("paywalls/readme.md"), "readme");
  assert.equal(read("config"), "a file");
  assert.equal(fs.existsSync(path.join(dir, "paywalls/a/gone.ts")), false);
  assert.equal(read("theme/colors.ts"), "c");
  assert.equal(read("assets/logo.png"), "png");
});

test("an unreadable lock in the repo refuses the push, and overwrite replaces it with mine", async () => {
  const repo = bareRepo();
  seed(repo, [file("superwall.lock", "{ truncated"), file("paywalls/b/app/index.tsx", "b\n")]);
  const files = [file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("9") })];

  await assert.rejects(
    pushSourceTree({ access: access(repo.remote), files, message: messageFor("a", 8) }),
    (error: unknown) => error instanceof SourceLockUnreadableError && /--overwrite-source/.test(error.message),
  );
  assert.equal(blob(repo.dir, "superwall.lock"), "{ truncated");

  await pushSourceTree({ access: access(repo.remote), overwrite: true, files, message: messageFor("a", 8) });
  assert.equal(JSON.parse(blob(repo.dir, "superwall.lock")).paywalls.a.ios.paywallId, "9");
  assert.equal(blob(repo.dir, "paywalls/b/app/index.tsx"), "b\n");
});

test("with no sync point, a push that changes nothing still records this project's tree, so the next edit merges", async () => {
  const repo = bareRepo();
  const mine = file("paywalls/a/app/index.tsx", "a\n");
  const remoteHead = seed(repo, [mine, file("paywalls/b/app/index.tsx", "b\n")]);

  const first = await pushSourceTree({ access: access(repo.remote), files: [mine], message: messageFor("a", 8) });
  assert.equal(first.status, "unchanged");
  assert.deepEqual(treeFiles(repo.dir), ["paywalls/a/app/index.tsx", "paywalls/b/app/index.tsx"]);
  assert.equal(headOf(repo.dir, "main^1"), remoteHead);
  assert.equal(first.syncedTo, headOf(repo.dir, "main^2"));

  const second = await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [file("paywalls/a/app/index.tsx", "a2\n")],
    message: messageFor("a", 9),
  });
  assert.equal(second.status, "committed");
  assert.equal(blob(repo.dir, "paywalls/a/app/index.tsx"), "a2\n");
  assert.equal(blob(repo.dir, "paywalls/b/app/index.tsx"), "b\n");
});

test("with no sync point, a remote whose whole tree matches this project is adopted as is", async () => {
  const repo = bareRepo();
  const files = [file("paywalls/a/app/index.tsx", "a\n")];
  const remoteHead = seed(repo, files);
  const result = await pushSourceTree({ access: access(repo.remote), files, message: messageFor("a", 8) });
  assert.deepEqual(result, { commitSha: remoteHead, status: "unchanged", syncedTo: remoteHead });
});

test("a project push that can't land names the project's shared files, not a paywall", () => {
  assert.match(new SourceConflictError(["design/tokens.css"], "project").message, /the project's shared files/);
  assert.match(new SourceDivergedError(["design/tokens.css"], "project").message, /the project's shared files/);
});

test("a project push with no sync point records none, so a stale paywall pushed after it is refused, not landed", async () => {
  const repo = bareRepo();
  seed(repo, [file("paywalls/b/app/index.tsx", "new\n"), file("design/tokens.css", "old\n")]);
  const files = [file("paywalls/b/app/index.tsx", "stale\n"), file("design/tokens.css", "mine\n")];
  const project = { kind: "project" as const, applicationId: "42", framework: "0.4.2" };

  const shared = await pushSourceTree({ access: access(repo.remote), overwrite: true, files, message: project });
  assert.equal(shared.syncedTo, undefined);
  assert.equal(blob(repo.dir, "design/tokens.css"), "mine\n");
  assert.equal(blob(repo.dir, "paywalls/b/app/index.tsx"), "new\n");

  const again = await pushSourceTree({ access: access(repo.remote), files, message: project });
  assert.deepEqual({ status: again.status, syncedTo: again.syncedTo }, { status: "unchanged", syncedTo: undefined });

  await assert.rejects(
    pushSourceTree({ access: access(repo.remote), base: shared.syncedTo, files, message: messageFor("b", 8) }),
    SourceDivergedError,
  );
  assert.equal(blob(repo.dir, "paywalls/b/app/index.tsx"), "new\n");
});

test("a check refuses a remote that differs with no sync point, and lands nothing", async () => {
  const repo = bareRepo();
  const theirs = await pushSourceTree({ access: access(repo.remote), files: [file("config.ts", "theirs\n")], message });

  await assert.rejects(
    pushSourceTree({ access: access(repo.remote), check: true, files: [file("config.ts", "mine\n")], message: messageFor("b") }),
    (error: unknown) => error instanceof SourceDivergedError && error.files.join() === "config.ts",
  );
  assert.equal(headOf(repo.dir), theirs.commitSha);
});

test("a check refuses a conflict against the sync point, and lands nothing", async () => {
  const repo = bareRepo();
  const first = await pushSourceTree({ access: access(repo.remote), files: [file("package.json", "base\n")], message });
  const alice = await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [file("package.json", "alice\n")],
    message: { ...message, version: 8 },
  });

  await assert.rejects(
    pushSourceTree({
      access: access(repo.remote),
      base: first.syncedTo,
      check: true,
      files: [file("package.json", "bob\n")],
      message: messageFor("b"),
    }),
    (error: unknown) => error instanceof SourceConflictError && error.files.join() === "package.json",
  );
  assert.equal(headOf(repo.dir), alice.commitSha);
});

test("a check that passes merges a teammate's push locally and still lands nothing", async () => {
  const repo = bareRepo();
  const shared = file("package.json", "base\n");
  const first = await pushSourceTree({ access: access(repo.remote), files: [shared], message });
  const alice = await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    files: [shared, file("paywalls/a/app/index.tsx", "alice\n")],
    message: messageFor("a", 8),
  });

  const checked = await pushSourceTree({
    access: access(repo.remote),
    base: first.syncedTo,
    check: true,
    files: [shared, file("paywalls/b/app/index.tsx", "bob\n")],
    message: messageFor("b"),
  });

  assert.equal(checked.syncedTo, undefined);
  assert.equal(headOf(repo.dir), alice.commitSha);
  assert.deepEqual(treeFiles(repo.dir), ["package.json", "paywalls/a/app/index.tsx"]);
});

test("a check with no sync point passes a new paywall beside a teammate's, and lands nothing", async () => {
  const repo = bareRepo();
  const shared = file("package.json", "same\n");
  const theirs = await pushSourceTree({
    access: access(repo.remote),
    files: [shared, file("paywalls/a/app/index.tsx", "alice\n")],
    message: messageFor("a"),
  });

  const checked = await pushSourceTree({
    access: access(repo.remote),
    check: true,
    files: [shared, file("paywalls/b/app/index.tsx", "bob\n")],
    message: messageFor("b"),
  });

  assert.equal(checked.status, "committed");
  assert.equal(headOf(repo.dir), theirs.commitSha);
});

test("configParameter single-quotes the pair and escapes quotes the way git dequotes them", () => {
  assert.equal(
    configParameter("http.extraHeader", "Authorization: Bearer abc"),
    "'http.extraHeader=Authorization: Bearer abc'",
  );
  assert.equal(configParameter("user.name", "O'Brien"), "'user.name=O'\\''Brien'");
  const dir = temp("superwall-quote-");
  execFileSync("git", ["init", "--quiet", dir]);
  const read = execFileSync("git", ["-C", dir, "config", "--get", "user.name"], {
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_PARAMETERS: configParameter("user.name", "O'Brien") },
  });
  assert.equal(read.trim(), "O'Brien");
});

test("gitEnv carries the header in GIT_CONFIG_PARAMETERS and drops inherited GIT_CONFIG_* config", () => {
  const saved = { ...process.env };
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = "http.extraHeader";
  process.env.GIT_CONFIG_VALUE_0 = "X-Leak: yes";
  process.env.GIT_CONFIG_PARAMETERS = "'core.editor=vi'";
  try {
    const env = gitEnv("art_v1_deadbeefcafebabe?expires=1790000000", { GIT_AUTHOR_NAME: "A" });
    assert.equal(env.GIT_CONFIG_PARAMETERS, "'http.extraHeader=Authorization: Bearer art_v1_deadbeefcafebabe'");
    assert.equal(env.GIT_CONFIG_COUNT, undefined);
    assert.equal(env.GIT_CONFIG_KEY_0, undefined);
    assert.equal(env.GIT_CONFIG_VALUE_0, undefined);
    assert.equal(env.GIT_TERMINAL_PROMPT, "0");
    assert.equal(env.GIT_AUTHOR_NAME, "A");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

function gitIgnoringEnvConfig(): string {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = temp("superwall-oldgit-");
  fs.writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh\nunset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0\nexec "${real}" "$@"\n`,
    { mode: 0o755 },
  );
  return bin;
}

test("the source token reaches an HTTP remote through a git that ignores GIT_CONFIG_COUNT, as git before 2.31 does", async () => {
  const savedPath = process.env.PATH;
  process.env.PATH = `${gitIgnoringEnvConfig()}${path.delimiter}${savedPath ?? ""}`;
  const seen: (string | undefined)[] = [];
  const server = http.createServer((request, response) => {
    seen.push(request.headers.authorization);
    if (request.headers.authorization !== "Bearer art_v1_deadbeefcafebabe") {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="source"' }).end();
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const error = await pushSourceTree({
      access: access(`http://127.0.0.1:${port}/org1-app42.git`),
      files: [file("paywalls/a/index.tsx", "export default 1;\n")],
      message: messageFor("a"),
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /could not read Username|terminal prompts disabled/);
    assert.doesNotMatch(error.message, /deadbeefcafebabe/);
    assert.ok(seen.length > 0);
    for (const header of seen) assert.equal(header, "Bearer art_v1_deadbeefcafebabe");
  } finally {
    process.env.PATH = savedPath;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("parseGitVersion reads plain, Apple and Windows git versions and nothing else", () => {
  assert.equal(parseGitVersion("git version 2.10.1\n"), "2.10.1");
  assert.equal(parseGitVersion("git version 2.50.1 (Apple Git-155)\n"), "2.50.1");
  assert.equal(parseGitVersion("git version 2.45.1.windows.1\n"), "2.45.1");
  assert.equal(parseGitVersion("git version 2.9\n"), "2.9");
  assert.equal(parseGitVersion("hub version 2.14.2\n"), undefined);
  assert.equal(parseGitVersion(""), undefined);
});

test("isSupportedGitVersion holds the floor at git 2.9", () => {
  assert.equal(isSupportedGitVersion("1.9.5"), false);
  assert.equal(isSupportedGitVersion("2.8.6"), false);
  assert.equal(isSupportedGitVersion("2.9"), true);
  assert.equal(isSupportedGitVersion("2.9.0"), true);
  assert.equal(isSupportedGitVersion("2.10.1"), true);
  assert.equal(isSupportedGitVersion("3.0.0"), true);
});

test("assertSupportedGit names the git below the floor and lets an unknown version through", () => {
  assert.throws(
    () => assertSupportedGit({ path: "/opt/old/bin/git", version: "2.7.4" }),
    (error: unknown) =>
      error instanceof GitTooOldError &&
      error.message ===
        "Source sync needs git 2.9 or newer; found git 2.7.4 at /opt/old/bin/git. Install a newer git, or put one first on PATH, then try again.",
  );
  assertSupportedGit({ path: "/usr/bin/git", version: "2.9.0" });
  assertSupportedGit({ path: "/usr/bin/git", version: undefined });
  assert.throws(
    () => assertSupportedGit({ path: undefined, version: "2.7.4" }),
    (error: unknown) =>
      error instanceof GitTooOldError &&
      error.message ===
        "Source sync needs git 2.9 or newer; found git 2.7.4. Install a newer git, or put one first on PATH, then try again.",
  );
});

function fakeGit(script: string): string {
  const bin = temp("superwall-fakegit-");
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return bin;
}

test("selectGit reports the git PATH resolves first, its version, and no version when it can't be read", async () => {
  const savedPath = process.env.PATH;
  try {
    const old = fakeGit('echo "git version 2.7.4"');
    process.env.PATH = `${old}${path.delimiter}${savedPath ?? ""}`;
    assert.deepEqual(await selectGit(), { path: path.join(old, "git"), version: "2.7.4" });

    const odd = fakeGit('echo "git (custom build)"');
    process.env.PATH = `${odd}${path.delimiter}${savedPath ?? ""}`;
    assert.deepEqual(await selectGit(), { path: path.join(odd, "git"), version: undefined });
  } finally {
    process.env.PATH = savedPath;
  }
});

test("pullSourceTree refuses a git below the floor before it runs git", async () => {
  const savedPath = process.env.PATH;
  const old = fakeGit('echo "git version 2.7.4"');
  process.env.PATH = `${old}${path.delimiter}${savedPath ?? ""}`;
  try {
    await assert.rejects(
      pullSourceTree({ access: access("http://127.0.0.1:9/org1-app42.git"), files: [] }),
      (error: unknown) =>
        error instanceof GitTooOldError && error.message.includes(`found git 2.7.4 at ${path.join(old, "git")}.`),
    );
  } finally {
    process.env.PATH = savedPath;
  }
});

test("a token that never reaches the remote fails with what git ran and its version, never the token", async () => {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = fakeGit(
    `if [ "$1" = "--version" ]; then echo "git version 2.8.0"; exit 0; fi\nunset GIT_CONFIG_PARAMETERS\nexec "${real}" "$@"`,
  );
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ""}`;
  const server = http.createServer((_request, response) => {
    response.writeHead(401, { "WWW-Authenticate": 'Basic realm="source"' }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const error = await pushSourceTree({
      access: access(`http://127.0.0.1:${port}/org1-app42.git`),
      files: [file("paywalls/a/index.tsx", "export default 1;\n")],
      message: messageFor("a"),
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof Error);
    assert.ok(
      error.message.startsWith(
        "git clone failed: the source repo refused its token, or the token never reached git " +
          `(git 2.8.0 at ${path.join(bin, "git")}). git said: could not read Username`,
      ),
      error.message,
    );
    assert.doesNotMatch(error.message, /deadbeefcafebabe/);
  } finally {
    process.env.PATH = savedPath;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const projectMessage = { kind: "project" as const, applicationId: "42", framework: "0.4.2" };

function syncedWithThrowaway(repo: { remote: string }): string {
  return seed(repo, [
    file("package.json", "shared\n"),
    file("paywalls/a/app/index.tsx", "a\n"),
    file("paywalls/zz-throwaway/app/index.tsx", "gone\n"),
    file("funnels/old/config.ts", "old\n"),
    lockWith({ a: bound("1"), "zz-throwaway": bound("2") }),
  ]);
}

test("a project push removes a surface folder deleted locally and unbound in the lock", async () => {
  const repo = bareRepo();
  const base = syncedWithThrowaway(repo);

  const result = await pushSourceTree({
    access: access(repo.remote),
    base,
    files: [file("package.json", "shared\n"), file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("1") })],
    message: projectMessage,
  });

  assert.equal(result.status, "committed");
  assert.deepEqual(treeFiles(repo.dir), ["package.json", "paywalls/a/app/index.tsx", "superwall.lock"]);
});

test("a paywall push also removes another surface folder deleted locally and unbound in the lock", async () => {
  const repo = bareRepo();
  const base = syncedWithThrowaway(repo);

  await pushSourceTree({
    access: access(repo.remote),
    base,
    files: [file("package.json", "shared\n"), file("paywalls/a/app/index.tsx", "a2\n"), lockWith({ a: bound("1") })],
    message: messageFor("a", 8),
  });

  assert.deepEqual(treeFiles(repo.dir), ["package.json", "paywalls/a/app/index.tsx", "superwall.lock"]);
  assert.equal(blob(repo.dir, "paywalls/a/app/index.tsx"), "a2\n");
});

const changedPaths = (repo: string): string[] =>
  execFileSync("git", ["--git-dir", repo, "show", "--name-status", "--no-renames", "--format=", "main"], { encoding: "utf8" })
    .trim()
    .split("\n")
    .sort();

test("a rename stopped after another paywall's commit loses nothing, and the project commit moves it in one commit", async () => {
  const repo = bareRepo();
  const base = seed(repo, [
    file("package.json", "shared\n"),
    file("paywalls/a/app/index.tsx", "a\n"),
    file("paywalls/c/app/index.tsx", "c\n"),
    lockWith({ a: bound("1"), c: bound("3") }),
  ]);
  const files = [
    file("package.json", "shared\n"),
    file("paywalls/b/app/index.tsx", "a\n"),
    file("paywalls/c/app/index.tsx", "c2\n"),
    lockWith({ b: bound("1"), c: bound("3") }),
  ];

  await pushSourceTree({ access: access(repo.remote), base, files, message: messageFor("c", 8) });

  assert.deepEqual(treeFiles(repo.dir), [
    "package.json",
    "paywalls/a/app/index.tsx",
    "paywalls/c/app/index.tsx",
    "superwall.lock",
  ]);
  const stopped = JSON.parse(blob(repo.dir, "superwall.lock")) as LockFile;
  assert.equal(stopped.paywalls.a?.ios?.paywallId, "1");
  assert.equal(stopped.paywalls.b, undefined);

  await pushSourceTree({ access: access(repo.remote), base: headOf(repo.dir), files, message: projectMessage });

  assert.deepEqual(changedPaths(repo.dir), [
    "A\tpaywalls/b/app/index.tsx",
    "D\tpaywalls/a/app/index.tsx",
    "M\tsuperwall.lock",
  ]);
  const moved = JSON.parse(blob(repo.dir, "superwall.lock")) as LockFile;
  assert.equal(moved.paywalls.a, undefined);
  assert.equal(moved.paywalls.b?.ios?.paywallId, "1");
});

test("a rename whose new folder changed removes the old folder in the same commit that adds the new one", async () => {
  const repo = bareRepo();
  const base = seed(repo, [
    file("package.json", "shared\n"),
    file("paywalls/a/app/index.tsx", "a\n"),
    lockWith({ a: bound("1") }),
  ]);

  await pushSourceTree({
    access: access(repo.remote),
    base,
    files: [file("package.json", "shared\n"), file("paywalls/b/app/index.tsx", "b\n"), lockWith({ b: bound("1") })],
    message: messageFor("b", 8),
  });

  assert.deepEqual(changedPaths(repo.dir), [
    "A\tpaywalls/b/app/index.tsx",
    "D\tpaywalls/a/app/index.tsx",
    "M\tsuperwall.lock",
  ]);
});

test("with a stale sync point, only the folder this project deleted is removed and every teammate change stays", async () => {
  const repo = bareRepo();
  const base = seed(repo, [
    file("package.json", "shared\n"),
    file("paywalls/a/app/index.tsx", "a\n"),
    file("paywalls/theirs/app/index.tsx", "theirs\n"),
    file("paywalls/zz-throwaway/app/index.tsx", "gone\n"),
    lockWith({ a: bound("1"), theirs: bound("4"), "zz-throwaway": bound("2") }),
  ]);
  seed(repo, [file("paywalls/theirs/app/index.tsx", "theirs edited\n")]);
  seed(repo, [file("paywalls/added/app/index.tsx", "added\n")]);

  await pushSourceTree({
    access: access(repo.remote),
    base,
    files: [
      file("package.json", "shared\n"),
      file("paywalls/a/app/index.tsx", "a\n"),
      file("paywalls/theirs/app/index.tsx", "theirs\n"),
      lockWith({ a: bound("1"), theirs: bound("4") }),
    ],
    message: projectMessage,
  });

  assert.deepEqual(treeFiles(repo.dir), [
    "package.json",
    "paywalls/a/app/index.tsx",
    "paywalls/added/app/index.tsx",
    "paywalls/theirs/app/index.tsx",
    "superwall.lock",
  ]);
  assert.equal(blob(repo.dir, "paywalls/theirs/app/index.tsx"), "theirs edited\n");
});

const twoApps = (paywalls: Record<string, SurfaceBindings>) =>
  file("superwall.lock", formatLock({ version: 1, apps: { ios: "42", android: "77" }, paywalls, funnels: {} }));

test("a removed folder bound on two apps also leaves the repo's lock, so a pull gets no binding without a folder", async () => {
  const repo = bareRepo();
  const both: SurfaceBindings = { ios: { paywallId: "2" }, android: { paywallId: "5" } };
  const base = seed(repo, [
    file("package.json", "shared\n"),
    file("paywalls/a/app/index.tsx", "a\n"),
    file("paywalls/gone/app/index.tsx", "gone\n"),
    twoApps({ a: bound("1"), gone: both }),
  ]);

  await pushSourceTree({
    access: access(repo.remote),
    base,
    files: [file("package.json", "shared\n"), file("paywalls/a/app/index.tsx", "a\n"), twoApps({ a: bound("1") })],
    message: projectMessage,
  });

  assert.deepEqual(treeFiles(repo.dir), ["package.json", "paywalls/a/app/index.tsx", "superwall.lock"]);
  assert.deepEqual(Object.keys((JSON.parse(blob(repo.dir, "superwall.lock")) as LockFile).paywalls), ["a"]);
});

test("a paywall bound only on another app never lands in this app's repo, and never refuses a paywall push", async () => {
  const repo = bareRepo();
  const base = seed(repo, [
    file("package.json", "shared\n"),
    file("paywalls/a/app/index.tsx", "a\n"),
    twoApps({ a: bound("1") }),
  ]);
  const files = [
    file("package.json", "shared\n"),
    file("paywalls/a/app/index.tsx", "a2\n"),
    file("paywalls/c/app/index.tsx", "android only\n"),
    twoApps({ a: bound("1"), c: { android: { paywallId: "5" } } }),
  ];

  await pushSourceTree({ access: access(repo.remote), base, files, message: messageFor("a", 8) });
  assert.ok(!treeFiles(repo.dir).includes("paywalls/c/app/index.tsx"));
  assert.equal(blob(repo.dir, "paywalls/a/app/index.tsx"), "a2\n");

  await pushSourceTree({ access: access(repo.remote), base: headOf(repo.dir), files, message: projectMessage });
  assert.ok(!treeFiles(repo.dir).includes("paywalls/c/app/index.tsx"));
});

test("a surface folder deleted locally but still bound in the lock stays in the repo", async () => {
  const repo = bareRepo();
  const base = syncedWithThrowaway(repo);

  await pushSourceTree({
    access: access(repo.remote),
    base,
    files: [file("package.json", "shared\n"), file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("1"), "zz-throwaway": bound("2") })],
    message: projectMessage,
  });

  assert.ok(treeFiles(repo.dir).includes("paywalls/zz-throwaway/app/index.tsx"));
  assert.ok(!treeFiles(repo.dir).includes("funnels/old/config.ts"));
});

test("with no sync point, a surface folder missing locally is never removed", async () => {
  const repo = bareRepo();
  seed(repo, [
    file("package.json", "shared\n"),
    file("paywalls/a/app/index.tsx", "a\n"),
    file("paywalls/zz-throwaway/app/index.tsx", "gone\n"),
  ]);

  await pushSourceTree({
    access: access(repo.remote),
    files: [file("package.json", "shared\n"), file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("1") })],
    message: projectMessage,
  });

  assert.ok(treeFiles(repo.dir).includes("paywalls/zz-throwaway/app/index.tsx"));
});

test("overwrite never removes a surface folder missing locally", async () => {
  const repo = bareRepo();
  const base = syncedWithThrowaway(repo);

  await pushSourceTree({
    access: access(repo.remote),
    base,
    overwrite: true,
    files: [file("package.json", "mine\n"), file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("1") })],
    message: messageFor("a", 8),
  });

  assert.ok(treeFiles(repo.dir).includes("paywalls/zz-throwaway/app/index.tsx"));
});

test("a rename removes the old folder when the new one is pushed", async () => {
  const repo = bareRepo();
  const base = syncedWithThrowaway(repo);

  await pushSourceTree({
    access: access(repo.remote),
    base,
    files: [
      file("package.json", "shared\n"),
      file("paywalls/b/app/index.tsx", "a\n"),
      file("paywalls/zz-throwaway/app/index.tsx", "gone\n"),
      file("funnels/old/config.ts", "old\n"),
      lockWith({ b: bound("1"), "zz-throwaway": bound("2") }),
    ],
    message: messageFor("b", 8),
  });

  const tree = treeFiles(repo.dir);
  assert.ok(tree.includes("paywalls/b/app/index.tsx"));
  assert.ok(!tree.includes("paywalls/a/app/index.tsx"));
  assert.ok(tree.includes("paywalls/zz-throwaway/app/index.tsx"));
  const lock = JSON.parse(blob(repo.dir, "superwall.lock"));
  assert.equal(lock.paywalls.a, undefined);
  assert.equal(lock.paywalls.b.ios.paywallId, "1");
});

test("removing a folder a teammate changed since the sync point is refused with the conflict error", async () => {
  const repo = bareRepo();
  const base = syncedWithThrowaway(repo);
  const teammate = seed(repo, [file("paywalls/zz-throwaway/app/index.tsx", "teammate\n")]);

  await assert.rejects(
    pushSourceTree({
      access: access(repo.remote),
      base,
      files: [file("package.json", "shared\n"), file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("1") })],
      message: projectMessage,
    }),
    (error: unknown) =>
      error instanceof SourceConflictError && error.files.join() === "paywalls/zz-throwaway/app/index.tsx",
  );
  assert.equal(headOf(repo.dir), teammate);
});

test("removing a folder a teammate added a file to since the sync point is refused with the conflict error", async () => {
  const repo = bareRepo();
  const base = syncedWithThrowaway(repo);
  const teammate = seed(repo, [file("paywalls/zz-throwaway/app/new.tsx", "teammate\n")]);

  await assert.rejects(
    pushSourceTree({
      access: access(repo.remote),
      base,
      files: [file("package.json", "shared\n"), file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("1") })],
      message: projectMessage,
    }),
    (error: unknown) =>
      error instanceof SourceConflictError && error.files.join() === "paywalls/zz-throwaway/app/new.tsx",
  );
  assert.equal(headOf(repo.dir), teammate);
});

test("removing a folder whose binding a teammate changed since the sync point is refused with the conflict error", async () => {
  const repo = bareRepo();
  const base = syncedWithThrowaway(repo);
  const teammate = seed(repo, [lockWith({ a: bound("1"), "zz-throwaway": bound("99") })]);

  await assert.rejects(
    pushSourceTree({
      access: access(repo.remote),
      base,
      files: [file("package.json", "shared\n"), file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("1") })],
      message: projectMessage,
    }),
    (error: unknown) => error instanceof SourceConflictError && error.files.join() === "paywalls/zz-throwaway/",
  );
  assert.equal(headOf(repo.dir), teammate);
  assert.equal(blob(repo.dir, "paywalls/zz-throwaway/app/index.tsx"), "gone\n");
});

test("a surface a teammate added after the sync point is never removed", async () => {
  const repo = bareRepo();
  const base = syncedWithThrowaway(repo);
  seed(repo, [file("paywalls/new/app/index.tsx", "teammate\n")]);

  await pushSourceTree({
    access: access(repo.remote),
    base,
    files: [file("package.json", "shared\n"), file("paywalls/a/app/index.tsx", "a\n"), lockWith({ a: bound("1") })],
    message: projectMessage,
  });

  assert.deepEqual(treeFiles(repo.dir), ["package.json", "paywalls/a/app/index.tsx", "paywalls/new/app/index.tsx", "superwall.lock"]);
});

test("materializing deletes the removed surface folders and keeps the others", () => {
  const dir = temp("superwall-materialize-");
  for (const relative of ["paywalls/a/index.tsx", "paywalls/b/index.tsx", "funnels/f/config.ts"]) {
    fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
    fs.writeFileSync(path.join(dir, relative), "x");
  }

  materializeSourceTree(dir, [file("paywalls/a/index.tsx", "a")], scopeA, {
    removed: [{ kind: "funnel", id: "f" }],
  });

  assert.ok(fs.existsSync(path.join(dir, "paywalls/b/index.tsx")));
  assert.ok(!fs.existsSync(path.join(dir, "funnels/f")));
});

test("materializing writes an added surface's files even under a project scope", () => {
  const dir = temp("superwall-materialize-");
  fs.mkdirSync(path.join(dir, "paywalls/b"), { recursive: true });
  fs.writeFileSync(path.join(dir, "paywalls/b/index.tsx"), "b");

  materializeSourceTree(
    dir,
    [file("paywalls/new/index.tsx", "new"), file("paywalls/skip/index.tsx", "skip"), file("DESIGN.md", "d")],
    { kind: "project" },
    { added: [{ kind: "paywall", id: "new" }] },
  );

  assert.equal(fs.readFileSync(path.join(dir, "paywalls/new/index.tsx"), "utf8"), "new");
  assert.ok(!fs.existsSync(path.join(dir, "paywalls/skip")));
  assert.equal(fs.readFileSync(path.join(dir, "paywalls/b/index.tsx"), "utf8"), "b");
  assert.equal(fs.readFileSync(path.join(dir, "DESIGN.md"), "utf8"), "d");
});

function recordingGit(log: string, after = ""): string {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = temp("superwall-recording-git-");
  fs.writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n"${real}" "$@"\nstatus=$?\n${after}\nexit $status\n`,
    { mode: 0o755 },
  );
  return bin;
}

async function withWarnings<T>(work: () => Promise<T>): Promise<{ value: T; warnings: string[] }> {
  const warnings: string[] = [];
  const warn = ui.warn;
  ui.warn = (text: string) => warnings.push(text);
  try {
    return { value: await work(), warnings };
  } finally {
    ui.warn = warn;
  }
}

test("every git call in the temp clone runs with auto-maintenance and auto-gc off", async () => {
  const repo = bareRepo();
  seed(repo, [file("paywalls/b/index.tsx", "export default 2;\n")]);
  const log = path.join(temp("superwall-git-log-"), "argv");
  const savedPath = process.env.PATH;
  process.env.PATH = `${recordingGit(log)}${path.delimiter}${savedPath ?? ""}`;
  try {
    await pushSourceTree({
      access: access(repo.remote),
      files: [file("paywalls/a/index.tsx", "export default 1;\n")],
      message: messageFor("a"),
    });
    await pullSourceTree({ access: access(repo.remote), files: [] });
  } finally {
    process.env.PATH = savedPath;
  }

  const calls = fs
    .readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "" && line !== "--version");
  assert.ok(calls.some((line) => / commit /.test(line)));
  assert.ok(calls.some((line) => / clone /.test(line)));
  for (const line of calls) {
    assert.match(line, /-c maintenance\.auto=false -c gc\.auto=0 /, line);
  }
});

const LOCK_CLONE = [
  'case "$PWD" in',
  '  */superwall-source-*|*/superwall-pull-*)',
  '    if [ -d .git ]; then mkdir -p .git/locked && touch .git/locked/kept && chmod 555 .git/locked; fi',
  "    ;;",
  "esac",
].join("\n");

function leftover(warnings: readonly string[]): string {
  const found = warnings.join("\n").match(/temporary source clone (\S+) \(/)?.[1];
  assert.ok(found, warnings.join("\n"));
  fs.chmodSync(path.join(found, ".git", "locked"), 0o755);
  fs.rmSync(found, { recursive: true, force: true });
  return found;
}

test("a temp clone that cannot be removed warns with its path and keeps the push's result", async () => {
  const repo = bareRepo();
  const log = path.join(temp("superwall-git-log-"), "argv");
  const savedPath = process.env.PATH;
  process.env.PATH = `${recordingGit(log, LOCK_CLONE)}${path.delimiter}${savedPath ?? ""}`;
  try {
    const { value, warnings } = await withWarnings(() =>
      pushSourceTree({
        access: access(repo.remote),
        files: [file("paywalls/a/index.tsx", "export default 1;\n")],
        message: messageFor("a"),
      }),
    );
    assert.equal(value.status, "committed");
    assert.equal(value.commitSha, headOf(repo.dir));
    assert.equal(warnings.length, 1);
    assert.match(leftover(warnings), /superwall-source-/);
  } finally {
    process.env.PATH = savedPath;
  }
});

test("a temp clone that cannot be removed warns with its path and keeps the pull's result", async () => {
  const repo = bareRepo();
  seed(repo, [file("paywalls/b/index.tsx", "export default 2;\n")]);
  const log = path.join(temp("superwall-git-log-"), "argv");
  const savedPath = process.env.PATH;
  process.env.PATH = `${recordingGit(log, LOCK_CLONE)}${path.delimiter}${savedPath ?? ""}`;
  try {
    const { value, warnings } = await withWarnings(() =>
      pullSourceTree({ access: access(repo.remote), files: [] }),
    );
    assert.ok(value);
    assert.equal(warnings.length, 1);
    leftover(warnings);
  } finally {
    process.env.PATH = savedPath;
  }
});

test("removing a temp clone retries busy directories and never throws", () => {
  const seen: unknown[] = [];
  const warnings: string[] = [];
  const warn = ui.warn;
  ui.warn = (text: string) => warnings.push(text);
  try {
    removeTempClone("/tmp/superwall-source-x", ((target: string, options: fs.RmOptions) => {
      seen.push([target, options]);
      throw Object.assign(new Error("ENOTEMPTY, Directory not empty"), { code: "ENOTEMPTY" });
    }) as typeof fs.rmSync);
  } finally {
    ui.warn = warn;
  }
  assert.deepEqual(seen, [
    ["/tmp/superwall-source-x", { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }],
  ]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /\/tmp\/superwall-source-x \(ENOTEMPTY, Directory not empty\)/);
});
