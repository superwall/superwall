import { execSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import pc from "picocolors";
import type { StudioUpdate, StudioUpdateKind } from "@superwall/studio/contract";
import type { CommandContext } from "@/program/command";
import type { SkillsUpdate } from "@/core/support/skills";
import { spawnStream } from "@/core/workflows/agent/drivers/spawn";
import { selectProjectInstall, type ProjectInstall } from "@/core/support/project-install";
import {
  readAutoUpdate,
  readSkillsSync,
  readUpdateCheck,
  writeAutoUpdate,
  writeUpdateCheck,
} from "@/core/state/config";
import { AUTO_UPDATE, RUNNING_VIA_NPX, VERSION } from "@/environment";

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const REGISTRY_URL = "https://registry.npmjs.org/superwall/";
const RELEASE_NOTES_URL = "https://github.com/superwall/superwall/releases/tag/v";

const pending: Array<Promise<unknown>> = [];

export function isNewerVersion(latest: string, current: string): boolean {
  const [latestCore = "", latestPre] = splitPrerelease(latest);
  const [currentCore = "", currentPre] = splitPrerelease(current);
  const l = latestCore.split(".").map((n) => parseInt(n, 10));
  const c = currentCore.split(".").map((n) => parseInt(n, 10));
  for (let i = 0; i < 3; i++) {
    const a = l[i] ?? 0;
    const b = c[i] ?? 0;
    if (Number.isNaN(a) || Number.isNaN(b)) return false;
    if (a !== b) return a > b;
  }
  if (currentPre === undefined) return false;
  if (latestPre === undefined) return true;
  return comparePrerelease(latestPre.split("."), currentPre.split(".")) > 0;
}

function splitPrerelease(full: string): [string, string | undefined] {
  const plus = full.indexOf("+");
  const version = plus === -1 ? full : full.slice(0, plus);
  const dash = version.indexOf("-");
  return dash === -1 ? [version, undefined] : [version.slice(0, dash), version.slice(dash + 1)];
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  const numeric = /^\d+$/;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i] ?? "";
    const y = b[i] ?? "";
    if (x === y) continue;
    if (numeric.test(x) && numeric.test(y)) return Number(x) - Number(y);
    if (numeric.test(x)) return -1;
    if (numeric.test(y)) return 1;
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

export type UpdateTag = "latest" | "next";

export function resolveUpdateTag(version: string = VERSION): UpdateTag {
  return splitPrerelease(version)[1] === undefined ? "latest" : "next";
}

async function selectLatestVersion(current: string = VERSION): Promise<string | null> {
  try {
    const res = await fetch(`${REGISTRY_URL}${resolveUpdateTag(current)}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const { version } = (await res.json()) as { version?: string };
    return version ?? null;
  } catch {
    return null;
  }
}

function majorOf(version: string): number {
  return parseInt(version.split(".")[0] ?? "", 10);
}

export function selectCachedLatest(current: string = VERSION): string | undefined {
  const tag = resolveUpdateTag(current);
  const cached = readUpdateCheck(tag);
  if ((cached?.tag ?? "latest") !== tag) return undefined;
  return cached?.latest;
}

function selectAvailableUpdate(current: string = VERSION): string | null {
  const latest = selectCachedLatest(current);
  if (!latest || !isNewerVersion(latest, current)) return null;
  return latest;
}

function recordLatest(latest: string, current: string = VERSION): void {
  writeUpdateCheck({ latest, tag: resolveUpdateTag(current), checkedAt: new Date().toISOString() });
}

export function refreshUpdateCheck(current: string = VERSION): void {
  if (process.env.NODE_TEST_CONTEXT) return;
  const tag = resolveUpdateTag(current);
  const cached = readUpdateCheck(tag);
  const age = cached?.checkedAt ? Date.now() - Date.parse(cached.checkedAt) : Infinity;
  if (age < CHECK_INTERVAL_MS && (cached?.tag ?? "latest") === tag) return;
  pending.push(
    selectLatestVersion(current).then((version) => {
      if (version) recordLatest(version, current);
    }),
  );
}

export async function flushUpdateCheck(capMs = 2000): Promise<void> {
  if (pending.length === 0) return;
  await Promise.race([
    Promise.allSettled(pending),
    new Promise((done) => setTimeout(done, capMs).unref()),
  ]);
}

export type UpdateKind = StudioUpdateKind;

export type AvailableUpdate = StudioUpdate;

function resolveUpdateKind(latest: string, current: string): UpdateKind {
  const [l = 0, lm = 0] = splitPrerelease(latest)[0]
    .split(".")
    .map((n) => parseInt(n, 10));
  const [c = 0, cm = 0] = splitPrerelease(current)[0]
    .split(".")
    .map((n) => parseInt(n, 10));
  if (l !== c) return "major";
  return lm !== cm ? "minor" : "patch";
}

export function resolveUpdate(
  dir: string = process.cwd(),
  current: string = VERSION,
): AvailableUpdate | undefined {
  const latest = selectAvailableUpdate(current);
  if (!latest) return undefined;
  const project = selectProjectInstall(dir, resolveUpdateTag(current));
  return {
    current,
    latest,
    kind: resolveUpdateKind(latest, current),
    command: project ? project.update : "superwall upgrade",
    notes: `${RELEASE_NOTES_URL}${latest}`,
  };
}

export function renderUpdateNotice(update: AvailableUpdate): string {
  const { current, latest, command, notes } = update;
  if (update.kind !== "major") {
    return `${pc.yellow("Update available")} ${current} → ${latest} · run ${pc.bold(command)}`;
  }
  return [
    pc.yellow(pc.bold(`Major update available ${current} → ${latest}`)),
    `  A major release may contain breaking changes. Read ${pc.cyan(notes)}`,
    `  Update: ${pc.bold(command)}`,
  ].join("\n");
}

export function maybeNotifyUpdate(stream: Pick<NodeJS.WriteStream, "write">): void {
  const update = resolveUpdate();
  if (update) stream.write(`${renderUpdateNotice(update)}\n`);
}

export function selectAutoUpdate(): string | null {
  if (process.env.NODE_TEST_CONTEXT || !AUTO_UPDATE()) return null;
  const latest = selectAvailableUpdate();
  if (!latest || majorOf(latest) !== majorOf(VERSION)) return null;
  const last = readAutoUpdate();
  if (last?.version === latest && Date.now() - Date.parse(last.startedAt) < CHECK_INTERVAL_MS)
    return null;
  return latest;
}

export function recordAutoUpdate(version: string): void {
  writeAutoUpdate({ version, startedAt: new Date().toISOString() });
}

export function printAutoUpdate(stream: Pick<NodeJS.WriteStream, "write">, version: string): void {
  stream.write(`${pc.dim(`Updating ${VERSION} → ${version} in the background`)}\n`);
}

export type GlobalManager = "bun" | "npm";

const INSTALL_ARGS: Record<GlobalManager, (spec: string) => string[]> = {
  bun: (spec) => ["add", "--global", spec],
  npm: (spec) => ["install", "--global", spec],
};

const BIN_DIR_ARGS: Record<GlobalManager, string[]> = {
  bun: ["pm", "bin", "--global"],
  npm: ["prefix", "--global"],
};

function selectRunningFile(): string {
  return process.argv[1] || fileURLToPath(import.meta.url);
}

function isInside(file: string, root: string): boolean {
  try {
    return realpathSync(file).startsWith(`${realpathSync(root)}${sep}`);
  } catch {
    return false;
  }
}

function selectNpmRoot(): string | undefined {
  try {
    const root = execSync("npm root --global", {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return root || undefined;
  } catch {
    return undefined;
  }
}

export function selectGlobalManager(file: string = selectRunningFile()): GlobalManager | undefined {
  const bunHome = process.env.BUN_INSTALL || join(homedir(), ".bun");
  if (isInside(file, join(bunHome, "install", "global", "node_modules"))) return "bun";
  const npmRoot = selectNpmRoot();
  if (npmRoot && isInside(file, npmRoot)) return "npm";
  return undefined;
}

export function isGlobalInstall(file?: string): boolean {
  return selectGlobalManager(file) !== undefined;
}

const SKILLS_OUTCOME: Record<SkillsUpdate, string> = {
  current: "Superwall skills are up to date",
  updated: "Superwall skills updated",
  failed: "Superwall skills not updated",
};

async function updateAgentSkills(
  ctx: CommandContext<"none">,
  work: () => Promise<SkillsUpdate>,
): Promise<SkillsUpdate> {
  const spin = ctx.ui.spinner();
  spin.start("Checking Superwall skills");
  const skills = await work().catch((): SkillsUpdate => "failed");
  spin.stop(SKILLS_OUTCOME[skills]);
  if (skills === "failed") {
    ctx.ui.warn("Couldn't update the Superwall skills. Run `superwall skills --force` to retry.");
  }
  return skills;
}

async function updateSkillsInProcess(): Promise<SkillsUpdate> {
  const { updateSkills } = await import("@/core/support/skills");
  return updateSkills();
}

async function selectInstalledCli(manager: GlobalManager): Promise<string | undefined> {
  const lines: string[] = [];
  const { code } = await spawnStream({
    bin: manager,
    cmdShim: true,
    args: BIN_DIR_ARGS[manager],
    cwd: process.cwd(),
    onStdoutLine: (line) => lines.push(line.trim()),
  });
  const dir = lines[0];
  if (code !== 0 || !dir) return undefined;
  const windows = process.platform === "win32";
  if (manager === "bun") return join(dir, windows ? "superwall.exe" : "superwall");
  return windows ? join(dir, "superwall.cmd") : join(dir, "bin", "superwall");
}

async function updateSkillsWithInstalledCli(
  manager: GlobalManager,
  version: string,
): Promise<SkillsUpdate> {
  const bin = await selectInstalledCli(manager);
  if (!bin || !existsSync(bin)) return "failed";
  const startedAt = Date.now();
  const result = await spawnStream({
    bin,
    cmdShim: true,
    args: ["skills", "--force", "--yes"],
    cwd: tmpdir(),
    onStdoutLine: () => {},
    onStderrLine: () => {},
  });
  if (result.code !== 0) return "failed";
  const sync = readSkillsSync();
  const synced = sync?.cliVersion === version && Date.parse(sync.syncedAt) >= startedAt;
  return synced ? "updated" : "failed";
}

export async function runUpgrade(ctx: CommandContext<"none">, pinned?: string): Promise<void> {
  const { ui } = ctx;

  if (RUNNING_VIA_NPX()) {
    const project = selectProjectInstall(process.cwd(), resolveUpdateTag());
    const latest = project ? (pinned ?? (await selectLatestVersion())) : null;
    const outdated = project ? isOutdated(project, latest) : false;
    if (project && outdated !== false) {
      ui.warn(renderProjectPin(project, latest));
    } else if (project) {
      ui.info(
        `This project's superwall \`${project.version}\` is the latest - nothing to upgrade.`,
      );
    } else {
      ui.info(
        "You're running via npx, which always fetches the latest published version - nothing to upgrade.",
      );
    }
    const skills = await updateAgentSkills(ctx, updateSkillsInProcess);
    if (ctx.json) {
      const data = { upgraded: false, via: "npx", skills, ...projectData(project, outdated) };
      return ctx.output.data(data);
    }
    return;
  }

  ui.intro("Superwall upgrade");
  const spin = ui.spinner();
  spin.start("Checking the latest version");
  const latest = pinned ?? (await selectLatestVersion());
  if (!latest) {
    spin.stop("Check failed");
    throw new Error("Couldn't reach the npm registry - try again.");
  }
  if (!isNewerVersion(latest, VERSION)) {
    spin.stop(`You're on the latest version (\`${VERSION}\`)`);
    const skills = await updateAgentSkills(ctx, updateSkillsInProcess);
    if (ctx.json) return ctx.output.data({ upgraded: false, version: VERSION, skills });
    return;
  }

  const running = selectGlobalManager();
  const manager = running ?? "npm";
  spin.message(`Upgrading \`${VERSION}\` → \`${latest}\``);
  const errors: string[] = [];
  const { code } = await spawnStream({
    bin: manager,
    cmdShim: true,
    args: INSTALL_ARGS[manager](`superwall@${latest}`),
    cwd: process.cwd(),
    onStdoutLine: () => {},
    onStderrLine: (line) => errors.push(line),
  }).catch((error: unknown) => {
    errors.push(error instanceof Error ? error.message : String(error));
    return { code: null };
  });
  if (code !== 0) {
    spin.stop("Upgrade failed");
    const detail = errors.slice(-3).join(" ").trim();
    const retry = [manager, ...INSTALL_ARGS[manager](`superwall@${resolveUpdateTag()}`)].join(" ");
    throw new Error(
      `${manager} couldn't upgrade the package${detail ? ` (${detail.slice(0, 200)})` : ""}. Try: ${retry}`,
    );
  }
  recordLatest(latest);
  spin.stop(`Upgraded \`${VERSION}\` → \`${latest}\``);
  const skills = await updateAgentSkills(ctx, () => updateSkillsWithInstalledCli(manager, latest));
  const project = selectProjectInstall(process.cwd(), resolveUpdateTag());
  const outdated = project ? isOutdated(project, latest) : false;
  const stale = running ? undefined : selectRunningFile();
  if (ctx.json) {
    return ctx.output.data({
      upgraded: true,
      from: VERSION,
      to: latest,
      via: manager,
      skills,
      ...(stale ? { notUpdated: stale } : {}),
      ...projectData(project, outdated),
    });
  }
  if (stale) ui.warn(renderStaleCopy(stale, latest));
  if (project && outdated) ui.warn(renderProjectPin(project, latest));
  if (stale || (project && outdated)) return;
  ui.outro("You're on the latest version.");
}

function renderStaleCopy(path: string, latest: string): string {
  return [
    `npm installed superwall \`${latest}\` globally, but the superwall you ran (${path}) isn't a global npm or bun install, so it still runs \`${VERSION}\`.`,
    "Update it the way you installed it, or run the global superwall instead.",
  ].join(" ");
}

function isOutdated(project: ProjectInstall, latest: string | null): boolean | null {
  if (latest === null) return null;
  return project.version === undefined || isNewerVersion(latest, project.version);
}

function renderProjectPin(project: ProjectInstall, latest: string | null): string {
  const pinned =
    project.version === undefined
      ? "a superwall of unknown version"
      : `superwall \`${project.version}\``;
  const runs = `This project runs its own ${pinned} from ${project.manifest}`;
  const compared =
    latest === null
      ? ", and the npm registry couldn't be reached to compare it with the latest."
      : `, not \`${latest}\`.`;
  return `${runs}${compared} Update it: ${project.update}`;
}

function projectData(
  project: ProjectInstall | undefined,
  outdated: boolean | null,
): {
  project?: { version: string | null; manifest: string; outdated: boolean | null; update: string };
} {
  if (!project) return {};
  const { version, manifest, update } = project;
  return { project: { version: version ?? null, manifest, outdated, update } };
}
