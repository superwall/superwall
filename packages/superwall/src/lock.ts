import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export type SurfaceBinding = {
  paywallId: string;
  snapshot?: string;
};

export type SurfaceBindings = Record<string, SurfaceBinding>;

export type PaywallOrigin = {
  paywallId: string;
  url: string;
};

export type ScreenOrigin = {
  path: string;
  framework: "swiftui" | "uikit" | "compose" | "android-views" | "react-native" | "flutter";
  screenshot?: string;
};

export type SurfaceOrigin = PaywallOrigin | ScreenOrigin;

export const isScreenOrigin = (origin: SurfaceOrigin): origin is ScreenOrigin => "path" in origin;

const isFileName = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && !/[\\/]/.test(value) && !value.startsWith(".");

const SCREEN_FRAMEWORKS: ReadonlySet<string> = new Set([
  "swiftui",
  "uikit",
  "compose",
  "android-views",
  "react-native",
  "flutter",
]);

const readOrigin = (candidate: Record<string, unknown>): SurfaceOrigin | undefined => {
  if (typeof candidate.paywallId === "string" && typeof candidate.url === "string") {
    return { paywallId: candidate.paywallId, url: candidate.url };
  }
  if (
    typeof candidate.path === "string" &&
    typeof candidate.framework === "string" &&
    SCREEN_FRAMEWORKS.has(candidate.framework)
  ) {
    const framework = candidate.framework as ScreenOrigin["framework"];
    return isFileName(candidate.screenshot)
      ? { path: candidate.path, framework, screenshot: candidate.screenshot }
      : { path: candidate.path, framework };
  }
  return undefined;
};

export type LockFile = {
  version: 1;
  apps: Record<string, string>;
  paywalls: Record<string, SurfaceBindings>;
  funnels: Record<string, SurfaceBindings>;
  origins?: Record<string, SurfaceOrigin>;
  sandboxes?: Record<string, SandboxLock>;
};

export type SandboxLock = {
  id: string;
  apps: Record<string, string>;
  keys: Record<string, string>;
  paywalls: Record<string, SurfaceBindings>;
  funnels: Record<string, SurfaceBindings>;
};

const emptyLock = (): LockFile => ({ version: 1, apps: {}, paywalls: {}, funnels: {} });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readBinding = (value: unknown): SurfaceBinding | undefined => {
  if (!isRecord(value) || typeof value.paywallId !== "string") return undefined;
  return typeof value.snapshot === "string"
    ? { paywallId: value.paywallId, snapshot: value.snapshot }
    : { paywallId: value.paywallId };
};

const readSection = (value: unknown): Record<string, SurfaceBindings> => {
  const section: Record<string, SurfaceBindings> = {};
  if (!isRecord(value)) return section;
  for (const [surfaceId, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    const bindings: SurfaceBindings = {};
    for (const [alias, candidate] of Object.entries(entry)) {
      const binding = readBinding(candidate);
      if (binding) bindings[alias] = binding;
    }
    if (Object.keys(bindings).length > 0) section[surfaceId] = bindings;
  }
  return section;
};

const readStrings = (value: unknown): Record<string, string> =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      )
    : {};

export class LockError extends Error {}

const readSandboxes = (value: unknown): Record<string, SandboxLock> => {
  const sandboxes: Record<string, SandboxLock> = {};
  if (value === undefined) return sandboxes;
  if (!isRecord(value)) {
    throw new LockError(
      "superwall.lock has a damaged sandboxes section — fix or remove it before using a branch.",
    );
  }
  for (const [name, candidate] of Object.entries(value)) {
    if (!isRecord(candidate) || typeof candidate.id !== "string") {
      throw new LockError(
        `superwall.lock has a damaged sandbox "${name}" — fix or remove its entry before using that branch.`,
      );
    }
    Object.defineProperty(sandboxes, name, {
      enumerable: true,
      writable: true,
      configurable: true,
      value: {
        id: candidate.id,
        apps: readStrings(candidate.apps),
        keys: readStrings(candidate.keys),
        paywalls: readSection(candidate.paywalls),
        funnels: readSection(candidate.funnels),
      },
    });
  }
  return sandboxes;
};

export const parseLock = (parsed: unknown): LockFile | undefined => {
  if (!isRecord(parsed)) return undefined;
  if (parsed.version !== 1) return undefined;
  const lock = emptyLock();
  if (isRecord(parsed.apps)) {
    for (const [alias, id] of Object.entries(parsed.apps)) {
      if (typeof id === "string") lock.apps[alias] = id;
    }
  }
  lock.paywalls = readSection(parsed.paywalls);
  lock.funnels = readSection(parsed.funnels);
  if (isRecord(parsed.origins)) {
    const origins: Record<string, SurfaceOrigin> = {};
    for (const [key, candidate] of Object.entries(parsed.origins)) {
      if (!isRecord(candidate)) continue;
      const origin = readOrigin(candidate);
      if (origin) origins[key] = origin;
    }
    if (Object.keys(origins).length > 0) lock.origins = origins;
  }
  const sandboxes = readSandboxes(parsed.sandboxes);
  if (Object.keys(sandboxes).length > 0) lock.sandboxes = sandboxes;
  return lock;
};

export const originOf = (
  lock: LockFile,
  kind: "paywall" | "funnel",
  surfaceId: string,
): SurfaceOrigin | undefined => lock.origins?.[`${kind}/${surfaceId}`];

export const readLock = (superwallDir: string): LockFile => {
  const file = path.join(superwallDir, "superwall.lock");
  if (!fs.existsSync(file)) return emptyLock();
  try {
    return parseLock(JSON.parse(fs.readFileSync(file, "utf8"))) ?? emptyLock();
  } catch (error) {
    if (error instanceof LockError) throw error;
  }
  return emptyLock();
};

export const firstBinding = (bindings: SurfaceBindings | undefined): SurfaceBinding | undefined =>
  bindings === undefined ? undefined : Object.values(bindings)[0];

export const boundPaywallIds = (bindings: SurfaceBindings | undefined): string[] =>
  bindings === undefined ? [] : Object.values(bindings).map((binding) => binding.paywallId);

const isNoBranch = (error: unknown): boolean => {
  const failure = error as { status?: unknown; code?: unknown; stderr?: unknown };
  if (failure.code === "ENOENT" || failure.status === 1) return true;
  return failure.status === 128 && /not a git repository/i.test(String(failure.stderr));
};

export const currentBranch = (
  dir: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined => {
  try {
    const branch = execFileSync("git", ["symbolic-ref", "--quiet", "HEAD"], {
      cwd: dir,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
      ),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).replace(/\r?\n$/, "");
    if (branch.startsWith("refs/heads/")) return branch.slice("refs/heads/".length);
  } catch (error) {
    if (!isNoBranch(error)) throw error;
  }
  const ci = env.GITHUB_HEAD_REF?.trim();
  return ci ? ci : undefined;
};

export const branchLock = (
  lock: LockFile,
  branch: string | undefined,
): { lock: LockFile; sandbox?: string } => {
  const sandboxes = lock.sandboxes;
  if (branch === undefined || sandboxes === undefined || !Object.hasOwn(sandboxes, branch))
    return { lock };
  const sandbox = sandboxes[branch];
  return {
    lock: { ...lock, apps: sandbox.apps, paywalls: sandbox.paywalls, funnels: sandbox.funnels },
    sandbox: branch,
  };
};

export const readBranchLock = (
  superwallDir: string,
  branchOf: (dir: string) => string | undefined = currentBranch,
): LockFile => {
  const lock = readLock(superwallDir);
  if (lock.sandboxes === undefined) return lock;
  return branchLock(lock, branchOf(superwallDir)).lock;
};
