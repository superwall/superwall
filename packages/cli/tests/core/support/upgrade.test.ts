import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  flushUpdateCheck,
  isGlobalInstall,
  selectGlobalManager,
  isNewerVersion,
  maybeNotifyUpdate,
  printAutoUpdate,
  recordAutoUpdate,
  refreshUpdateCheck,
  resolveUpdate,
  resolveUpdateTag,
  selectAutoUpdate,
  selectCachedLatest,
} from "@/core/support/upgrade";
import { command as upgrade } from "@/commands/support/upgrade";
import { readSkillsSync, writeSkillsSync } from "@/core/state/config";
import { VERSION } from "@/environment";
import { restoreBin, useBin } from "../../helpers/bin";
import { runCommand } from "../../helpers/command";
import { restoreFetch, useFetch } from "../../helpers/fetch";
import { clearHomes, useHome } from "../../helpers/home";

const REGISTRY = "registry.npmjs.org/superwall/latest";
const GITHUB_HEAD = "api.github.com/repos/superwall/skills/commits/next";
const testContext = process.env.NODE_TEST_CONTEXT;
const saved = {
  off: process.env.SUPERWALL_NO_UPDATE,
  ci: process.env.CI,
  target: process.env.SW_AUTO_UPDATE,
  bun: process.env.BUN_INSTALL,
  home: process.env.HOME,
};
const scratch: string[] = [];
const startDir = process.cwd();
const startEntry = process.argv[1];
const platform = Object.getOwnPropertyDescriptor(process, "platform");
const comspec = process.env.ComSpec;

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  process.chdir(startDir);
  if (startEntry !== undefined) process.argv[1] = startEntry;
  if (platform) Object.defineProperty(process, "platform", platform);
  restoreEnv("ComSpec", comspec);
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  restoreEnv("NODE_TEST_CONTEXT", testContext);
  restoreEnv("SUPERWALL_NO_UPDATE", saved.off);
  restoreEnv("CI", saved.ci);
  restoreEnv("SW_AUTO_UPDATE", saved.target);
  restoreEnv("BUN_INSTALL", saved.bun);
  restoreEnv("HOME", saved.home);
  restoreFetch();
  restoreBin();
  clearHomes();
  process.exitCode = 0;
});

const [MAJOR, MINOR, PATCH] = VERSION.split(".").map((part) => parseInt(part, 10)) as [
  number,
  number,
  number,
];
const MINOR_BUMP = `${MAJOR}.${MINOR + 1}.0`;
const PATCH_BUMP = `${MAJOR}.${MINOR}.${PATCH + 1}`;
const MAJOR_BUMP = `${MAJOR + 1}.0.0`;

function writeCheck(home: string, updateCheck: { latest?: string; checkedAt?: string }): void {
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ updateCheck }));
}

function writeConfig(home: string, config: Record<string, unknown>): void {
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify(config));
}

function readConfig(home: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")) as Record<
    string,
    unknown
  >;
}

function autoUpdating(): void {
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.SUPERWALL_NO_UPDATE;
  delete process.env.CI;
}

function globalInstall(): { bin: string; entry: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-global-"));
  const entry = path.join(root, "superwall", "bin", "superwall.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "");
  const bin = useBin({
    npm: `if [ "$1" = root ]; then echo "${root}"; else echo "$@" > "$(dirname "$0")/args"; fi`,
  });
  return { bin, entry };
}

function readCheck(home: string, key = "updateCheck"): unknown {
  const file = path.join(home, "config.json");
  if (!fs.existsSync(file)) return undefined;
  return (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>)[key];
}

function runningFromNpmGlobal(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sw-npm-root-"));
  scratch.push(root);
  const entry = path.join(root, "superwall", "bin", "superwall.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, "");
  process.argv[1] = entry;
  return `if [ "$1" = root ]; then echo "${root}"; exit 0; fi`;
}

function runningFrom(file: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
  process.argv[1] = file;
  return file;
}

const SYNC_SKILLS = `"${process.execPath}" -e 'const fs = require("fs"), file = process.env.SUPERWALL_HOME + "/config.json"; const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}; config.skillsSync = { cliVersion: process.env.SYNCED_VERSION || "99.0.0", syncedAt: new Date(Date.now() + Number(process.env.SYNCED_OFFSET || 0)).toISOString(), ref: "next" }; fs.writeFileSync(file, JSON.stringify(config))'`;

function fakeGlobalInstall(
  cli = SYNC_SKILLS,
  installed = (prefix: string) => path.join(prefix, "bin", "superwall"),
): {
  prefix: string;
  npmArgs(): string;
  cliArgs(): string;
  cliCwd(): string;
} {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), "sw-upgrade-prefix-"));
  scratch.push(prefix);
  const shim = installed(prefix);
  fs.mkdirSync(path.dirname(shim), { recursive: true });
  fs.writeFileSync(
    shim,
    `#!/bin/sh\npwd > "${prefix}/cwd"\necho "$@" > "${prefix}/args"\necho "Installing"; echo "npm warn" >&2\n${cli}\n`,
  );
  fs.chmodSync(shim, 0o755);
  const bin = useBin({
    npm: `${runningFromNpmGlobal()}\nif [ "$1" = prefix ]; then echo "${prefix}"; exit 0; fi\necho "$@" > "$(dirname "$0")/args"; echo "added 1 package"`,
  });
  const read = (dir: string) => fs.readFileSync(path.join(dir, "args"), "utf8").trim();
  return {
    prefix,
    npmArgs: () => read(bin),
    cliArgs: () => read(prefix),
    cliCwd: () => fs.readFileSync(path.join(prefix, "cwd"), "utf8").trim(),
  };
}

function fakeBunInstall(
  cli = SYNC_SKILLS,
  shimName = "superwall",
): {
  home: string;
  bunArgs(): string;
  npmCalled(): boolean;
  cliArgs(): string;
} {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sw-bun-home-"));
  scratch.push(home);
  process.env.BUN_INSTALL = home;
  const entry = path.join(home, "install", "global", "node_modules", "superwall", "bin", "superwall.js");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, `#!/bin/sh\necho "$@" > "${home}/args"\n${cli}\n`);
  fs.chmodSync(entry, 0o755);
  fs.mkdirSync(path.join(home, "bin"));
  fs.symlinkSync(entry, path.join(home, "bin", shimName));
  if (shimName !== "superwall") fs.symlinkSync(entry, path.join(home, "bin", "superwall"));
  process.argv[1] = path.join(home, "bin", "superwall");
  const bin = useBin({
    bun: `if [ "$1" = pm ]; then echo "${home}/bin"; exit 0; fi\necho "$@" > "$(dirname "$0")/bun-args"; echo "installed superwall"`,
    npm: `echo "$@" >> "$(dirname "$0")/npm-calls"`,
  });
  return {
    home,
    bunArgs: () => fs.readFileSync(path.join(bin, "bun-args"), "utf8").trim(),
    npmCalled: () => fs.existsSync(path.join(bin, "npm-calls")),
    cliArgs: () => fs.readFileSync(path.join(home, "args"), "utf8").trim(),
  };
}

function onWindows(): () => string[] {
  delete process.env.ComSpec;
  delete process.env.COMSPEC;
  const dir = useBin({
    "cmd.exe": `printf '%s\\n' "$*" >> "$(dirname "$0")/lines"; line="$4"; line="\${line#\\"}"; line="\${line%\\"}"; eval "$(printf '%s' "$line" | sed 's/\\^\\(.\\)/\\1/g; s/\\^\\(.\\)/\\1/g')"`,
  });
  Object.defineProperty(process, "platform", { value: "win32" });
  return () => fs.readFileSync(path.join(dir, "lines"), "utf8").trim().split("\n");
}

function recordStream(): { write(chunk: string): boolean; written: string[] } {
  const written: string[] = [];
  return {
    written,
    write: (chunk) => {
      written.push(chunk);
      return true;
    },
  };
}

test("version comparison handles major, minor, patch, and garbage", () => {
  assert.equal(isNewerVersion("1.0.1", "1.0.0"), true);
  assert.equal(isNewerVersion("1.1.0", "1.0.9"), true);
  assert.equal(isNewerVersion("2.0.0", "1.9.9"), true);
  assert.equal(isNewerVersion("1.0.0", "1.0.0"), false);
  assert.equal(isNewerVersion("1.0.0", "1.0.1"), false);
  assert.equal(isNewerVersion("0.9.9", "1.0.0"), false);
  assert.equal(isNewerVersion("garbage", "1.0.0"), false);
  assert.equal(isNewerVersion("1.0.0", "garbage"), false);
  assert.equal(isNewerVersion("1.2", "1.1.9"), true);
  assert.equal(isNewerVersion("1.2.0", "1.2"), false);
  assert.equal(isNewerVersion("1.2.1", "1.2"), true);
  assert.equal(isNewerVersion("1.2", "1.2.1"), false);
});

test("a release is newer than its own prereleases, and prereleases compare by identifier", () => {
  assert.equal(isNewerVersion("2.5.2", "2.5.2-beta.1"), true);
  assert.equal(isNewerVersion("2.5.2-beta.1", "2.5.2"), false);
  assert.equal(isNewerVersion("2.5.2-beta.2", "2.5.2-beta.1"), true);
  assert.equal(isNewerVersion("2.5.2-beta.10", "2.5.2-beta.9"), true);
  assert.equal(isNewerVersion("2.5.2-beta.1", "2.5.2-beta.1"), false);
  assert.equal(isNewerVersion("2.5.2-beta", "2.5.2-beta.1"), false);
  assert.equal(isNewerVersion("2.5.2-beta.1", "2.5.2-alpha.3"), true);
  assert.equal(isNewerVersion("2.5.2-1", "2.5.2-beta"), false);
  assert.equal(isNewerVersion("2.5.1", "2.5.2-beta.1"), false);
  assert.equal(isNewerVersion("2.6.0-beta.1", "2.5.2"), true);
});

test("flushing with no check in flight returns at once", async () => {
  const start = Date.now();
  await flushUpdateCheck(2000);
  assert.ok(Date.now() - start < 100);
});

const now = () => new Date().toISOString();

function noticeFor(latest: string): string {
  const home = useHome();
  writeCheck(home, { latest, checkedAt: now() });
  const stream = recordStream();
  maybeNotifyUpdate(stream);
  return stream.written.join("");
}

test("a patch or minor release is one line with the upgrade command", () => {
  assert.equal(noticeFor(PATCH_BUMP), `Update available ${VERSION} → ${PATCH_BUMP} · run superwall upgrade\n`);
  assert.equal(noticeFor(MINOR_BUMP), `Update available ${VERSION} → ${MINOR_BUMP} · run superwall upgrade\n`);
});

test("a major release is a block that warns of breaking changes and links its release notes", () => {
  assert.equal(
    noticeFor(MAJOR_BUMP),
    [
      `Major update available ${VERSION} → ${MAJOR_BUMP}`,
      `  A major release may contain breaking changes. Read https://github.com/superwall/superwall/releases/tag/v${MAJOR_BUMP}`,
      "  Update: superwall upgrade",
      "",
    ].join("\n"),
  );
});

test("nothing is printed without a cached check, or when the cache isn't newer", () => {
  useHome();
  const empty = recordStream();
  maybeNotifyUpdate(empty);
  assert.deepEqual(empty.written, []);
  assert.equal(noticeFor(VERSION), "");
});

test("a project that pins superwall is told to bump its own copy", () => {
  inPinnedProject(VERSION, "pnpm-lock.yaml");
  assert.equal(
    noticeFor(MINOR_BUMP),
    `Update available ${VERSION} → ${MINOR_BUMP} · run cd superwall && pnpm add superwall@latest\n`,
  );
});

test("a project whose superwall is a symlink to a local checkout still gets the project command", () => {
  const linked = fs.mkdtempSync(path.join(os.tmpdir(), "sw-upgrade-linked-"));
  scratch.push(linked);
  fs.writeFileSync(path.join(linked, "package.json"), JSON.stringify({ name: "superwall", version: VERSION }));
  inPinnedProject(VERSION);
  const copy = path.join(process.cwd(), "superwall", "node_modules", "superwall");
  fs.rmSync(copy, { recursive: true });
  fs.symlinkSync(linked, copy);
  assert.equal(
    noticeFor(PATCH_BUMP),
    `Update available ${VERSION} → ${PATCH_BUMP} · run cd superwall && npm i superwall@latest\n`,
  );
});

test("the update is classified by the first number that moved", () => {
  const home = useHome();
  writeCheck(home, { latest: "3.0.0", checkedAt: now() });
  assert.equal(resolveUpdate(process.cwd(), "2.9.9")?.kind, "major");
  writeCheck(home, { latest: "2.6.0", checkedAt: now() });
  assert.equal(resolveUpdate(process.cwd(), "2.5.9")?.kind, "minor");
  writeCheck(home, { latest: "2.5.3", checkedAt: now() });
  assert.equal(resolveUpdate(process.cwd(), "2.5.2")?.kind, "patch");
});

test("a prerelease follows the next tag and is told to install superwall@next", () => {
  const home = useHome();
  writeConfig(home, { updateCheckNext: { latest: "2.6.0-beta.3", tag: "next", checkedAt: now() } });
  inPinnedProject("2.6.0-beta.2");
  assert.deepEqual(resolveUpdate(process.cwd(), "2.6.0-beta.2"), {
    current: "2.6.0-beta.2",
    latest: "2.6.0-beta.3",
    kind: "patch",
    command: "cd superwall && npm i superwall@next",
    notes: "https://github.com/superwall/superwall/releases/tag/v2.6.0-beta.3",
  });
  assert.equal(resolveUpdate(process.cwd(), VERSION), undefined);
});

test("a check cached from the latest tag is never compared with a prerelease, nor the other way", () => {
  const home = useHome();
  writeCheck(home, { latest: "2.6.0", checkedAt: now() });
  assert.equal(resolveUpdate(process.cwd(), "2.6.0-beta.2"), undefined);
  assert.equal(selectCachedLatest("2.6.0-beta.2"), undefined);
  writeConfig(home, { updateCheckNext: { latest: "99.0.0-beta.1", tag: "next", checkedAt: now() } });
  assert.equal(selectCachedLatest(VERSION), undefined);
  assert.equal(selectCachedLatest("2.6.0-beta.2"), "99.0.0-beta.1");
});

test("the tag is next for a prerelease and latest otherwise", () => {
  assert.equal(resolveUpdateTag("2.6.0-beta.2"), "next");
  assert.equal(resolveUpdateTag("2.5.2"), "latest");
  assert.equal(resolveUpdateTag("1.0.0+build-foo"), "latest");
  assert.equal(resolveUpdateTag("1.0.0-beta.1+build-foo"), "next");
  assert.equal(isNewerVersion("1.0.1", "1.0.0+build-foo"), true);
  assert.equal(isNewerVersion("1.0.0", "1.0.0+build-foo"), false);
  assert.equal(isNewerVersion("1.0.0-beta.2+sha-1", "1.0.0-beta.1+sha-9"), true);
});

test("a prerelease asks the registry for the next tag and keeps the latest check beside it", async () => {
  const home = useHome();
  const checkedAt = now();
  writeCheck(home, { latest: "2.5.2", checkedAt });
  delete process.env.NODE_TEST_CONTEXT;
  const log = useFetch([{ match: "registry.npmjs.org/superwall/next", body: { version: "2.6.0-beta.3" } }]);

  refreshUpdateCheck("2.6.0-beta.2");
  await flushUpdateCheck(1000);

  assert.equal(log.length, 1);
  assert.equal(log[0]!.url, "https://registry.npmjs.org/superwall/next");
  assert.deepEqual(readCheck(home), { latest: "2.5.2", checkedAt });
  assert.deepEqual({ ...(readCheck(home, "updateCheckNext") as object), checkedAt: undefined }, {
    latest: "2.6.0-beta.3",
    tag: "next",
    checkedAt: undefined,
  });
});

test("alternating a stable CLI and a beta pin asks the registry once per tag, not once per command", async () => {
  useHome();
  delete process.env.NODE_TEST_CONTEXT;
  const log = useFetch([
    { match: "registry.npmjs.org/superwall/next", body: { version: "2.6.0-beta.3" } },
    { match: REGISTRY, body: { version: "2.5.3" } },
  ]);

  for (const current of ["2.5.2", "2.6.0-beta.2", "2.5.2", "2.6.0-beta.2"]) {
    refreshUpdateCheck(current);
    await flushUpdateCheck(1000);
  }

  assert.deepEqual(
    log.map((call) => call.url),
    ["https://registry.npmjs.org/superwall/latest", "https://registry.npmjs.org/superwall/next"],
  );
  assert.equal(selectCachedLatest("2.5.2"), "2.5.3");
  assert.equal(selectCachedLatest("2.6.0-beta.2"), "2.6.0-beta.3");
});

test("an unreachable registry prints nothing and keeps no check", async () => {
  const home = useHome();
  delete process.env.NODE_TEST_CONTEXT;
  useFetch([{ match: REGISTRY, status: 503, body: {} }]);
  refreshUpdateCheck();
  await flushUpdateCheck(1000);
  const stream = recordStream();
  maybeNotifyUpdate(stream);
  assert.deepEqual(stream.written, []);
  assert.equal(readCheck(home), undefined);
});

test("test runs never check the registry", async () => {
  const home = useHome();
  const log = useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);

  refreshUpdateCheck();
  await flushUpdateCheck(1000);

  assert.equal(log.length, 0);
  assert.equal(readCheck(home), undefined);
});

test("a stale check asks the registry and records the latest version", async () => {
  const home = useHome();
  writeCheck(home, { latest: "0.0.1", checkedAt: "2000-01-01T00:00:00.000Z" });
  delete process.env.NODE_TEST_CONTEXT;
  const log = useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);

  refreshUpdateCheck();
  await flushUpdateCheck(1000);

  assert.equal(log.length, 1);
  assert.equal(log[0]!.url, "https://registry.npmjs.org/superwall/latest");
  const check = readCheck(home) as { latest: string; tag: string; checkedAt: string };
  assert.equal(check.latest, "99.0.0");
  assert.equal(check.tag, "latest");
  assert.ok(Date.now() - Date.parse(check.checkedAt) < 60_000);
});

test("a check from the last day is reused without asking the registry", async () => {
  const home = useHome();
  const checkedAt = new Date().toISOString();
  writeCheck(home, { latest: "1.0.0", checkedAt });
  delete process.env.NODE_TEST_CONTEXT;
  const log = useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);

  refreshUpdateCheck();
  await flushUpdateCheck(1000);

  assert.equal(log.length, 0);
  assert.deepEqual(readCheck(home), { latest: "1.0.0", checkedAt });
});

test("a failing or versionless registry answer leaves the cache untouched", async () => {
  const home = useHome();
  delete process.env.NODE_TEST_CONTEXT;

  useFetch([{ match: REGISTRY, status: 503, body: {} }]);
  refreshUpdateCheck();
  await flushUpdateCheck(1000);

  useFetch([{ match: REGISTRY, body: {} }]);
  refreshUpdateCheck();
  await flushUpdateCheck(1000);

  assert.equal(readCheck(home), undefined);
});

test("an upgrade installs the release, records it as checked and ends on the latest version", async () => {
  const home = useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const install = fakeGlobalInstall();

  const result = await runCommand(upgrade);

  assert.equal(install.npmArgs(), "install --global superwall@99.0.0");
  assert.match(
    result.said("spinner.stop").join(),
    new RegExp(`Upgraded \`${VERSION}\` → \`99\.0\.0\``),
  );
  assert.deepEqual(result.said("outro"), ["You're on the latest version."]);
  assert.equal((readCheck(home) as { latest: string }).latest, "99.0.0");
});

test("an upgrade syncs the skills with the newly installed CLI, outside any project", async () => {
  useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const install = fakeGlobalInstall();

  const result = await runCommand(upgrade);

  assert.equal(install.cliArgs(), "skills --force --yes");
  assert.equal(install.cliCwd(), fs.realpathSync(os.tmpdir()));
  assert.deepEqual(result.said("spinner.start").slice(-1), ["Checking Superwall skills"]);
  assert.deepEqual(result.said("spinner.stop").slice(-1), ["Superwall skills updated"]);
  assert.deepEqual(result.said("warn"), []);

  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const asJson = await runCommand(upgrade, { json: true });
  assert.deepEqual(asJson.json, { upgraded: true, from: VERSION, to: "99.0.0", via: "npm", skills: "updated" });
});

test("on Windows, the upgrade runs npm through cmd and syncs skills with superwall.cmd under the prefix", async () => {
  useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const install = fakeGlobalInstall(SYNC_SKILLS, (prefix) => path.join(prefix, "superwall.cmd"));

  const cmd = onWindows();

  const result = await runCommand(upgrade, { json: true });

  assert.deepEqual(cmd(), [
    '/d /s /c "npm root --global"',
    '/d /s /c "npm ^^^"install^^^" ^^^"--global^^^" ^^^"superwall@99.0.0^^^""',
    '/d /s /c "npm ^^^"prefix^^^" ^^^"--global^^^""',
    `/d /s /c "${install.prefix}/superwall.cmd ^^^"skills^^^" ^^^"--force^^^" ^^^"--yes^^^""`,
  ]);
  assert.equal(install.npmArgs(), "install --global superwall@99.0.0");
  assert.equal(install.cliArgs(), "skills --force --yes");
  assert.deepEqual(result.json, { upgraded: true, from: VERSION, to: "99.0.0", via: "npm", skills: "updated" });
});

test("skills the new CLI can't sync are reported without failing the upgrade", async () => {
  useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  fakeGlobalInstall(`${SYNC_SKILLS}; exit 1`);

  const result = await runCommand(upgrade);

  assert.deepEqual(result.said("spinner.stop").slice(-2), [
    `Upgraded \`${VERSION}\` → \`99.0.0\``,
    "Superwall skills not updated",
  ]);
  assert.deepEqual(result.said("warn"), [
    "Couldn't update the Superwall skills. Run `superwall skills --force` to retry.",
  ]);
  assert.deepEqual(result.said("outro"), ["You're on the latest version."]);
  assert.notEqual(process.exitCode, 1);
});

test("a sync the new CLI didn't record, for its own version, since it started, is not updated", async () => {
  for (const cli of [
    "exit 0",
    `SYNCED_VERSION=98.0.0 ${SYNC_SKILLS}`,
    `SYNCED_OFFSET=-60000 ${SYNC_SKILLS}`,
  ]) {
    useHome();
    useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
    fakeGlobalInstall(cli);

    const result = await runCommand(upgrade, { json: true });

    assert.deepEqual(
      result.json,
      { upgraded: true, from: VERSION, to: "99.0.0", via: "npm", skills: "failed" },
      cli,
    );
    restoreBin();
  }
});

test("skills are not updated when the newly installed CLI can't be found or run", async () => {
  useHome();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "sw-upgrade-prefix-"));
  scratch.push(empty);
  const unrunnable = fs.mkdtempSync(path.join(os.tmpdir(), "sw-upgrade-prefix-"));
  scratch.push(unrunnable);
  fs.mkdirSync(path.join(unrunnable, "bin"));
  fs.writeFileSync(path.join(unrunnable, "bin", "superwall"), "not executable");

  for (const npm of [
    "exit 0",
    'if [ "$1" = prefix ]; then exit 1; fi',
    `if [ "$1" = prefix ]; then echo "${empty}"; fi`,
    `if [ "$1" = prefix ]; then echo "${unrunnable}"; fi`,
  ]) {
    useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
    useBin({ npm: `${runningFromNpmGlobal()}\n${npm}` });

    const result = await runCommand(upgrade, { json: true });

    assert.deepEqual(
      result.json,
      { upgraded: true, from: VERSION, to: "99.0.0", via: "npm", skills: "failed" },
      npm,
    );
    assert.notEqual(process.exitCode, 1);
    restoreBin();
  }
});

test("on the latest version, upgrade checks the skills repo now and syncs what moved", async () => {
  useHome();
  writeSkillsSync({
    cliVersion: VERSION,
    syncedAt: new Date().toISOString(),
    ref: "next",
    sourceSha: "abc",
  });
  const bin = useBin({ npx: 'echo "$@" >> "$(dirname "$0")/npx-calls"', git: "exit 1" });
  const npxCalls = () => {
    const file = path.join(bin, "npx-calls");
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : [];
  };

  useFetch([
    { match: REGISTRY, body: { version: VERSION } },
    { match: GITHUB_HEAD, body: { sha: "abc" } },
  ]);
  const current = await runCommand(upgrade, { json: true });
  assert.deepEqual(current.json, { upgraded: false, version: VERSION, skills: "current" });
  assert.deepEqual(npxCalls(), []);

  useFetch([
    { match: REGISTRY, body: { version: VERSION } },
    { match: GITHUB_HEAD, body: { sha: "moved" } },
  ]);
  const moved = await runCommand(upgrade);
  assert.deepEqual(moved.said("spinner.stop").slice(-1), ["Superwall skills updated"]);
  assert.equal(npxCalls().length, 2);
  assert.equal(readSkillsSync()?.sourceSha, "moved");
});

test("a failed install with nothing on stderr still points at the manual command", async () => {
  const home = useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  useBin({ npm: "exit 1" });

  const result = await runCommand(upgrade);

  assert.deepEqual(result.said("error"), [
    "npm couldn't upgrade the package. Try: npm install --global superwall@latest",
  ]);
  assert.equal(process.exitCode, 1);
  assert.equal(readCheck(home), undefined);
});

test("a newer minor or patch release in the cache is due for an automatic update", () => {
  const home = useHome();
  autoUpdating();

  writeCheck(home, { latest: MINOR_BUMP, checkedAt: new Date().toISOString() });
  assert.equal(selectAutoUpdate(), MINOR_BUMP);

  writeCheck(home, { latest: PATCH_BUMP, checkedAt: new Date().toISOString() });
  assert.equal(selectAutoUpdate(), PATCH_BUMP);
});

test("a major release, the current version or no cache never updates on its own", () => {
  const home = useHome();
  autoUpdating();
  assert.equal(selectAutoUpdate(), null);

  writeCheck(home, { latest: MAJOR_BUMP, checkedAt: new Date().toISOString() });
  assert.equal(selectAutoUpdate(), null);

  writeCheck(home, { latest: VERSION, checkedAt: new Date().toISOString() });
  assert.equal(selectAutoUpdate(), null);
});

test("the switch, CI and test runs turn the automatic update off", () => {
  const home = useHome();
  writeCheck(home, { latest: MINOR_BUMP, checkedAt: new Date().toISOString() });
  assert.equal(selectAutoUpdate(), null);

  autoUpdating();
  process.env.SUPERWALL_NO_UPDATE = "1";
  assert.equal(selectAutoUpdate(), null);

  delete process.env.SUPERWALL_NO_UPDATE;
  process.env.CI = "true";
  assert.equal(selectAutoUpdate(), null);
});

test("a release already being installed is not started again for a day", () => {
  const home = useHome();
  autoUpdating();
  const updateCheck = { latest: MINOR_BUMP, checkedAt: new Date().toISOString() };

  writeCheck(home, updateCheck);
  recordAutoUpdate(MINOR_BUMP);
  const recorded = readConfig(home).autoUpdate as { version: string; startedAt: string };
  assert.equal(recorded.version, MINOR_BUMP);
  assert.ok(Date.now() - Date.parse(recorded.startedAt) < 60_000);
  assert.equal(selectAutoUpdate(), null);

  writeConfig(home, {
    updateCheck,
    autoUpdate: { version: MINOR_BUMP, startedAt: "2000-01-01T00:00:00.000Z" },
  });
  assert.equal(selectAutoUpdate(), MINOR_BUMP);

  writeConfig(home, {
    updateCheck,
    autoUpdate: { version: PATCH_BUMP, startedAt: new Date().toISOString() },
  });
  assert.equal(selectAutoUpdate(), MINOR_BUMP);
});

test("a started update says so in one dim line", () => {
  const stream = recordStream();

  printAutoUpdate(stream, MINOR_BUMP);

  assert.deepEqual(stream.written, [`Updating ${VERSION} → ${MINOR_BUMP} in the background\n`]);
});

test("an automatic update installs the version it was given, without asking the registry", async () => {
  const home = useHome();
  const log = useFetch([]);
  const install = fakeGlobalInstall(`SYNCED_VERSION=${MINOR_BUMP} ${SYNC_SKILLS}`);
  process.env.SW_AUTO_UPDATE = MINOR_BUMP;

  const result = await runCommand(upgrade, { json: true });

  assert.equal(log.length, 0);
  assert.equal(install.npmArgs(), `install --global superwall@${MINOR_BUMP}`);
  assert.deepEqual(result.json, {
    upgraded: true,
    from: VERSION,
    to: MINOR_BUMP,
    via: "npm",
    skills: "updated",
  });
  assert.equal((readCheck(home) as { latest: string }).latest, MINOR_BUMP);
});

test("only the CLI npm installed globally counts as an npm global install", () => {
  const install = globalInstall();

  assert.equal(selectGlobalManager(install.entry), "npm");
  assert.equal(isGlobalInstall(install.entry), true);
  assert.equal(
    selectGlobalManager(
      path.join(os.tmpdir(), "project", "node_modules", "superwall", "bin", "superwall.js"),
    ),
    undefined,
  );
  assert.equal(selectGlobalManager(), undefined);
});

test("a CLI under bun's global node_modules is a bun global install, wherever BUN_INSTALL puts it", () => {
  const bunHome = fs.mkdtempSync(path.join(os.tmpdir(), "sw-bun-home-"));
  scratch.push(bunHome);
  const entry = runningFrom(
    path.join(bunHome, "install", "global", "node_modules", "superwall", "bin", "superwall.js"),
  );
  globalInstall();

  process.env.BUN_INSTALL = bunHome;
  assert.equal(selectGlobalManager(entry), "bun");
  assert.equal(isGlobalInstall(entry), false);

  delete process.env.BUN_INSTALL;
  assert.equal(selectGlobalManager(entry), undefined);
  process.env.HOME = bunHome;
  fs.renameSync(path.join(bunHome, "install"), path.join(bunHome, ".bun-install"));
  fs.mkdirSync(path.join(bunHome, ".bun"));
  fs.renameSync(path.join(bunHome, ".bun-install"), path.join(bunHome, ".bun", "install"));
  const atDefault = path.join(bunHome, ".bun", "install", "global", "node_modules", "superwall", "bin", "superwall.js");
  assert.equal(selectGlobalManager(atDefault), "bun");
});

test("on Windows, npm is asked for its global root through cmd", () => {
  const install = globalInstall();

  const cmd = onWindows();

  assert.equal(isGlobalInstall(install.entry), true);
  assert.deepEqual(cmd(), ['/d /s /c "npm root --global"']);
});

test("an npm that can't name its global root means no global install", () => {
  const install = globalInstall();
  useBin({ npm: "exit 1" });
  assert.equal(isGlobalInstall(install.entry), false);

  useBin({ npm: "true" });
  assert.equal(isGlobalInstall(install.entry), false);
});

test("an automatic update to a version that isn't newer does nothing", async () => {
  useHome();
  writeSkillsSync({
    cliVersion: VERSION,
    syncedAt: new Date().toISOString(),
    ref: "next",
    sourceSha: "abc",
  });
  useFetch([{ match: GITHUB_HEAD, body: { sha: "abc" } }]);
  const install = globalInstall();
  process.env.SW_AUTO_UPDATE = VERSION;

  const result = await runCommand(upgrade, { json: true });

  assert.equal(fs.existsSync(path.join(install.bin, "args")), false);
  assert.deepEqual(result.json, { upgraded: false, version: VERSION, skills: "current" });
});

test("a bun global upgrades with bun, syncs skills with bun's superwall and never calls npm", async () => {
  const home = useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const install = fakeBunInstall();

  const result = await runCommand(upgrade);

  assert.equal(install.bunArgs(), "add --global superwall@99.0.0");
  assert.equal(install.cliArgs(), "skills --force --yes");
  assert.equal(install.npmCalled(), false);
  assert.deepEqual(result.said("spinner.stop").slice(-2), [
    `Upgraded \`${VERSION}\` → \`99.0.0\``,
    "Superwall skills updated",
  ]);
  assert.deepEqual(result.said("warn"), []);
  assert.deepEqual(result.said("outro"), ["You're on the latest version."]);
  assert.equal((readCheck(home) as { latest: string }).latest, "99.0.0");

  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const asJson = await runCommand(upgrade, { json: true });
  assert.deepEqual(asJson.json, { upgraded: true, from: VERSION, to: "99.0.0", via: "bun", skills: "updated" });
});

test("on Windows, a bun global upgrades through cmd and syncs skills with superwall.exe", async () => {
  useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const install = fakeBunInstall(SYNC_SKILLS, "superwall.exe");

  const cmd = onWindows();

  const result = await runCommand(upgrade, { json: true });

  assert.deepEqual(cmd(), [
    '/d /s /c "bun ^^^"add^^^" ^^^"--global^^^" ^^^"superwall@99.0.0^^^""',
    '/d /s /c "bun ^^^"pm^^^" ^^^"bin^^^" ^^^"--global^^^""',
    `/d /s /c "${install.home}/bin/superwall.exe ^^^"skills^^^" ^^^"--force^^^" ^^^"--yes^^^""`,
  ]);
  assert.deepEqual(result.json, { upgraded: true, from: VERSION, to: "99.0.0", via: "bun", skills: "updated" });
});

test("a failed bun install names bun and its own retry command", async () => {
  const home = useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  fakeBunInstall();
  useBin({ bun: "echo 'error: EACCES' >&2; exit 1" });

  const result = await runCommand(upgrade);

  assert.deepEqual(result.said("error"), [
    "bun couldn't upgrade the package (error: EACCES). Try: bun add --global superwall@latest",
  ]);
  assert.equal(process.exitCode, 1);
  assert.equal(readCheck(home), undefined);
});

test("a bun global with no bun on PATH fails with bun's retry command, not a crash", async () => {
  useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  fakeBunInstall();
  process.env.PATH = useBin({});

  const result = await runCommand(upgrade);

  assert.match(result.said("error").join(), /^bun couldn't upgrade the package \(.*ENOENT.*\)\. Try: bun add --global superwall@latest$/);
  assert.equal(process.exitCode, 1);
});

test("bun's superwall that can't be found leaves the skills not updated", async () => {
  for (const bun of ['if [ "$1" = pm ]; then exit 1; fi', 'if [ "$1" = pm ]; then echo /nowhere; fi']) {
    useHome();
    useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
    fakeBunInstall();
    useBin({ bun });

    const result = await runCommand(upgrade, { json: true });

    assert.deepEqual(
      result.json,
      { upgraded: true, from: VERSION, to: "99.0.0", via: "bun", skills: "failed" },
      bun,
    );
    restoreBin();
  }
});

test("a CLI neither npm nor bun installed globally is upgraded with npm and warned that it still runs the old version", async () => {
  useHome();
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const install = fakeGlobalInstall();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-pnpm-global-"));
  scratch.push(dir);
  const entry = runningFrom(path.join(dir, "superwall", "bin", "superwall.js"));

  const result = await runCommand(upgrade);

  assert.equal(install.npmArgs(), "install --global superwall@99.0.0");
  assert.deepEqual(result.said("warn"), [
    `npm installed superwall \`99.0.0\` globally, but the superwall you ran (${entry}) isn't a global npm or bun install, so it still runs \`${VERSION}\`. Update it the way you installed it, or run the global superwall instead.`,
  ]);
  assert.deepEqual(result.said("outro"), []);

  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const asJson = await runCommand(upgrade, { json: true });
  assert.deepEqual(asJson.json, {
    upgraded: true,
    from: VERSION,
    to: "99.0.0",
    via: "npm",
    skills: "updated",
    notUpdated: entry,
  });
});

test("an unmanaged CLI in an outdated project gets both warnings and no outro", async () => {
  useHome();
  inPinnedProject("2.0.0");
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  fakeGlobalInstall();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-pnpm-global-"));
  scratch.push(dir);
  runningFrom(path.join(dir, "superwall", "bin", "superwall.js"));

  const result = await runCommand(upgrade);

  const warned = result.said("warn");
  assert.equal(warned.length, 2);
  assert.match(warned[0] ?? "", /still runs/);
  assert.match(warned[1] ?? "", /This project runs its own superwall `2\.0\.0`/);
  assert.deepEqual(result.said("outro"), []);
});

const PIN_MANIFEST = path.join("superwall", "package.json");

function inPinnedProject(version: string, lockfile = "package-lock.json"): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-upgrade-project-"));
  scratch.push(dir);
  const files: Record<string, string> = {
    [PIN_MANIFEST]: JSON.stringify({ name: "paywalls", dependencies: { superwall: version } }),
    [path.join("superwall", "node_modules", "superwall", "package.json")]: JSON.stringify({ name: "superwall", version }),
    [path.join("superwall", lockfile)]: "",
  };
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  }
  process.chdir(dir);
}

function viaNpxWithCurrentSkills(): void {
  process.argv[1] = "/Users/dev/.npm/_npx/abc/node_modules/.bin/superwall";
  writeSkillsSync({ cliVersion: VERSION, syncedAt: new Date().toISOString(), ref: "next", sourceSha: "abc" });
}

test("an upgrade in a project that pins an older superwall says the pin still runs and how to update it", async () => {
  useHome();
  inPinnedProject("2.0.0", "bun.lock");
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  fakeGlobalInstall();

  const result = await runCommand(upgrade);

  assert.equal(result.said("warn").at(-1), [
    `This project runs its own superwall \`2.0.0\` from ${PIN_MANIFEST}, not \`99.0.0\`.`,
    "Update it: cd superwall && bun add superwall@latest",
  ].join(" "));
  assert.deepEqual(result.said("outro"), []);

  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  const asJson = await runCommand(upgrade, { json: true });
  assert.deepEqual((asJson.json as { project: unknown }).project, {
    version: "2.0.0",
    manifest: PIN_MANIFEST,
    outdated: true,
    update: "cd superwall && bun add superwall@latest",
  });
});

test("an upgrade in a project already pinning the new release ends on the latest version", async () => {
  useHome();
  inPinnedProject("99.0.0");
  useFetch([{ match: REGISTRY, body: { version: "99.0.0" } }]);
  fakeGlobalInstall();

  const result = await runCommand(upgrade);

  assert.deepEqual(result.said("warn"), []);
  assert.deepEqual(result.said("outro"), ["You're on the latest version."]);
});

test("under npx, an older project pin is named with its update command instead of nothing to upgrade", async () => {
  useHome();
  inPinnedProject("2.0.0");
  viaNpxWithCurrentSkills();
  useFetch([
    { match: REGISTRY, body: { version: "99.0.0" } },
    { match: GITHUB_HEAD, body: { sha: "abc" } },
  ]);

  const result = await runCommand(upgrade, { json: false });

  assert.deepEqual(result.said("info"), []);
  assert.deepEqual(result.said("warn"), [
    `This project runs its own superwall \`2.0.0\` from ${PIN_MANIFEST}, not \`99.0.0\`. Update it: cd superwall && npm i superwall@latest`,
  ]);

  useFetch([
    { match: REGISTRY, body: { version: "99.0.0" } },
    { match: GITHUB_HEAD, body: { sha: "abc" } },
  ]);
  const asJson = await runCommand(upgrade, { json: true });
  assert.deepEqual(asJson.json, {
    upgraded: false,
    via: "npx",
    skills: "current",
    project: { version: "2.0.0", manifest: PIN_MANIFEST, outdated: true, update: "cd superwall && npm i superwall@latest" },
  });
});

test("under npx, a project pin on the latest release has nothing to upgrade", async () => {
  useHome();
  inPinnedProject("2.0.0");
  viaNpxWithCurrentSkills();
  useFetch([
    { match: REGISTRY, body: { version: "2.0.0" } },
    { match: GITHUB_HEAD, body: { sha: "abc" } },
  ]);

  const result = await runCommand(upgrade, { json: true });

  assert.deepEqual(result.said("info"), ["This project's superwall `2.0.0` is the latest - nothing to upgrade."]);
  assert.equal((result.json as { project: { outdated: boolean } }).project.outdated, false);
});

test("under npx, an unreachable registry leaves a project pin unknown, never current", async () => {
  useHome();
  inPinnedProject("2.0.0");
  viaNpxWithCurrentSkills();
  useFetch([
    { match: REGISTRY, fail: true },
    { match: GITHUB_HEAD, body: { sha: "abc" } },
  ]);

  const result = await runCommand(upgrade, { json: true });

  assert.match(result.said("warn").join(), /npm registry couldn't be reached.*Update it: cd superwall && npm i superwall@latest/);
  assert.equal((result.json as { project: { outdated: boolean | null } }).project.outdated, null);
});
