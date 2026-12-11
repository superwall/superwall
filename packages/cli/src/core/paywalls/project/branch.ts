import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitHasNoAnswer } from "./git";
import { readLock, type LockFile, type SandboxState } from "./lock";

const run = promisify(execFile);

export const gitEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_") || key === "GIT_SSH_COMMAND"));

export class SandboxSelectionError extends Error {}

export interface SelectedSandbox {
  name: string;
  sandbox: SandboxState;
}

export async function currentBranch(dir: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  try {
    const { stdout } = await run("git", ["symbolic-ref", "--quiet", "HEAD"], { cwd: dir, env: gitEnv() });
    const branch = stdout.replace(/\r?\n$/, "");
    if (branch.startsWith("refs/heads/")) return branch.slice("refs/heads/".length);
  } catch (error) {
    if (!gitHasNoAnswer(error)) throw error;
  }
  const ci = env.GITHUB_HEAD_REF;
  return ci !== undefined && ci.trim() !== "" ? ci : undefined;
}

export function selectSandbox(
  lock: LockFile,
  options: { branch: string | undefined; requested?: string },
): SelectedSandbox | undefined {
  const sandboxes = lock.sandboxes ?? {};
  if (options.requested !== undefined) {
    const sandbox = Object.hasOwn(sandboxes, options.requested) ? sandboxes[options.requested] : undefined;
    if (sandbox) return { name: options.requested, sandbox };
    throw new SandboxSelectionError(
      `superwall.lock has no sandbox "${options.requested}" — \`superwall sandbox list\` shows them, \`superwall sandbox create ${options.requested}\` makes it.`,
    );
  }
  if (options.branch === undefined) return undefined;
  const sandbox = Object.hasOwn(sandboxes, options.branch) ? sandboxes[options.branch] : undefined;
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
