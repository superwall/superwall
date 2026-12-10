import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readLock, type LockFile, type SandboxState } from "./lock";

const run = promisify(execFile);

export class SandboxSelectionError extends Error {}

export interface SelectedSandbox {
  name: string;
  sandbox: SandboxState;
}

const isNoBranch = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" || code === "ENOENT";
};

export async function currentBranch(dir: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  try {
    const { stdout } = await run("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: dir });
    const branch = stdout.trim();
    if (branch !== "") return branch;
  } catch (error) {
    if (!isNoBranch(error)) throw error;
  }
  const ci = env.GITHUB_HEAD_REF?.trim();
  return ci ? ci : undefined;
}

export function selectSandbox(
  lock: LockFile,
  options: { branch: string | undefined; requested?: string },
): SelectedSandbox | undefined {
  const sandboxes = lock.sandboxes ?? {};
  if (options.requested !== undefined) {
    const sandbox = sandboxes[options.requested];
    if (sandbox) return { name: options.requested, sandbox };
    throw new SandboxSelectionError(
      `superwall.lock has no sandbox "${options.requested}" — \`superwall sandbox list\` shows them, \`superwall sandbox create ${options.requested}\` makes it.`,
    );
  }
  if (options.branch === undefined) return undefined;
  const sandbox = sandboxes[options.branch];
  return sandbox ? { name: options.branch, sandbox } : undefined;
}

export async function sandboxFor(
  superwallDir: string,
  requested: string | undefined,
  branchOf: (dir: string) => Promise<string | undefined> = currentBranch,
): Promise<string | undefined> {
  const lock = readLock(superwallDir);
  const branch = requested === undefined && lock.sandboxes !== undefined ? await branchOf(superwallDir) : undefined;
  return selectSandbox(lock, { branch, ...(requested === undefined ? {} : { requested }) })?.name;
}
