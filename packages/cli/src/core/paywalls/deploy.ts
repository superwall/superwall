import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { CommandContext } from "@/program/command";
import { ApiError } from "@/core/api/client";
import {
  deploySandbox,
  getSandboxDiff,
  type SandboxDeployment,
  type SandboxDiff,
} from "@/core/api/resources";
import { currentBranch, gitEnv, sandboxFor } from "@/core/paywalls/project/branch";
import { gitHasNoAnswer } from "@/core/paywalls/project/git";
import { locateSuperwallDir } from "@/core/paywalls/project/locate";
import {
  readLock,
  writeLock,
  type CampaignState,
  type LockFile,
  type SandboxState,
  type SurfaceBindings,
} from "@/core/paywalls/project/lock";

const run = promisify(execFile);

export class DeployError extends Error {}

export interface DeployInput {
  dir?: string;
  sandbox?: string;
  dryRun: boolean;
  yes: boolean;
}

export interface DeploySeams {
  superwallDir?: (dir: string | undefined) => Promise<string>;
  branch?: (dir: string) => Promise<string | undefined>;
  head?: (dir: string) => Promise<string | undefined>;
}

async function headRevision(dir: string): Promise<string | undefined> {
  try {
    const { stdout } = await run("git", ["rev-parse", "HEAD"], { cwd: dir, env: gitEnv() });
    return stdout.trim() || undefined;
  } catch (error) {
    if (gitHasNoAnswer(error, [/ambiguous argument 'HEAD'/, /unknown revision/])) return undefined;
    throw error;
  }
}

const KIND_ORDER = [
  "product",
  "entitlement",
  "paywall",
  "campaign",
  "placement",
  "audience",
  "variant",
];

const kindRank = (kind: string): number => {
  const index = KIND_ORDER.indexOf(kind);
  return index === -1 ? KIND_ORDER.length : index;
};

export function renderDiff(diff: SandboxDiff): string[] {
  const ordered = [...diff.changes].sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
  return ordered.map((change) => {
    const symbol = change.action === "create" ? "+" : change.action === "archive" ? "-" : "~";
    const production =
      change.productionId === undefined ? "" : ` (production ${change.productionId})`;
    return `${symbol} ${change.kind} ${change.id}${production}${change.summary === "" ? "" : `: ${change.summary}`}`;
  });
}

export function productionIds(
  diff: SandboxDiff,
  deployment: SandboxDeployment,
): Map<string, string> {
  const ids = new Map<string, string>();
  for (const change of diff.changes) {
    if (change.productionId !== undefined)
      ids.set(`${change.kind}:${change.id}`, change.productionId);
  }
  for (const entry of deployment.mapping) ids.set(`${entry.kind}:${entry.id}`, entry.productionId);
  return ids;
}

export interface LockMove {
  moved: number;
  unmapped: string[];
}

export function moveToProduction(
  lock: LockFile,
  sandbox: SandboxState,
  ids: Map<string, string>,
): LockMove {
  const unmapped: string[] = [];
  let moved = 0;

  for (const [name, state] of Object.entries(sandbox.products ?? {})) {
    const id = ids.get(`product:${state.id}`);
    if (id === undefined) {
      unmapped.push(`product ${name}`);
      continue;
    }
    lock.products = { ...lock.products, [name]: { ...state, id } };
    moved += 1;
  }

  for (const [campaignId, platforms] of Object.entries(sandbox.campaigns ?? {})) {
    const next: CampaignState = { ...lock.campaigns?.[campaignId] };
    for (const [platform, binding] of Object.entries(platforms)) {
      const id = ids.get(`campaign:${binding.id}`);
      const audiences: Record<string, string> = {};
      let complete = id !== undefined;
      for (const [audienceKey, audienceId] of Object.entries(binding.audiences)) {
        const mapped = ids.get(`audience:${audienceId}`);
        if (mapped === undefined) complete = false;
        else audiences[audienceKey] = mapped;
      }
      if (!complete || id === undefined) {
        unmapped.push(`campaign ${campaignId} (${platform})`);
        continue;
      }
      next[platform] = { ...binding, id, audiences };
      moved += 1;
    }
    if (Object.keys(next).length > 0) lock.campaigns = { ...lock.campaigns, [campaignId]: next };
  }

  for (const section of ["paywalls", "funnels"] as const) {
    for (const [surface, platforms] of Object.entries(sandbox[section])) {
      const next: SurfaceBindings = { ...lock[section][surface] };
      for (const [platform, binding] of Object.entries(platforms)) {
        const id = ids.get(`paywall:${binding.paywallId}`);
        if (id === undefined) {
          unmapped.push(
            `${section === "paywalls" ? "paywall" : "funnel"} ${surface} (${platform})`,
          );
          continue;
        }
        const current = next[platform];
        if (current?.paywallId !== id) moved += 1;
        const pending = current?.paywallId === id ? current.sourcePending : undefined;
        next[platform] =
          pending === undefined ? { paywallId: id } : { paywallId: id, sourcePending: pending };
      }
      if (Object.keys(next).length > 0) lock[section][surface] = next;
    }
  }
  return { moved, unmapped };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

export async function runDeploy(
  ctx: CommandContext<"required">,
  input: DeployInput,
  seams: DeploySeams = {},
): Promise<void> {
  const superwallDir = await (seams.superwallDir ?? locateSuperwallDir)(input.dir);
  const name = await sandboxFor(superwallDir, input.sandbox, seams.branch ?? currentBranch);
  if (name === undefined) {
    throw new DeployError(
      "Deploy merges a sandbox into production, and there is no sandbox for this git branch — `superwall sandbox create` makes one, or name it with --sandbox.",
    );
  }
  const sandbox = readLock(superwallDir).sandboxes?.[name];
  if (sandbox === undefined) throw new DeployError(`superwall.lock has no sandbox "${name}".`);

  const diff = await getSandboxDiff(ctx.api, sandbox.id);

  if (ctx.json && input.dryRun) {
    ctx.output.data({ sandbox: name, dryRun: true, ...diff });
    return;
  }
  if (!ctx.json) {
    ctx.ui.list({
      empty: `Sandbox "${name}" changes nothing in production.`,
      items: renderDiff(diff).map((label) => ({ label })),
    });
    for (const conflict of diff.conflicts) {
      const where = conflict.productionId === undefined ? "" : ` ${conflict.productionId}`;
      ctx.ui.warn(`Conflict: ${conflict.kind}${where} — ${conflict.reason}`);
    }
  }
  if (input.dryRun) return;

  if (diff.conflicts.length > 0) {
    throw new DeployError(
      `Production changed too, in ${plural(diff.conflicts.length, "place")}, so deploy refuses to overwrite it. Make the sandbox match production there, then run \`superwall deploy --dry-run\` again.`,
    );
  }
  if (diff.changes.length === 0) {
    if (ctx.json) ctx.output.data({ sandbox: name, deployed: false, ...diff });
    return;
  }

  if (!input.yes) {
    if (!ctx.interactive) {
      throw new DeployError(
        `Deploying sandbox "${name}" changes production. Pass --yes to go ahead, or --dry-run to look.`,
      );
    }
    const confirmed = await ctx.ui.confirm({
      message: `Merge sandbox "${name}" into production (${plural(diff.changes.length, "change")})?`,
      initial: false,
    });
    if (!confirmed) {
      ctx.ui.outro("Nothing was deployed.");
      return;
    }
  }

  const commit = await (seams.head ?? headRevision)(superwallDir);
  const deployment = await deploySandbox(ctx.api, sandbox.id, {
    revision: diff.revision,
    ...(commit === undefined
      ? {}
      : {
          source: { commit, branch: (await (seams.branch ?? currentBranch)(superwallDir)) ?? name },
        }),
  }).catch((error: unknown) => {
    if (error instanceof ApiError && (error.status === 409 || error.status === 412)) {
      throw new DeployError(
        `Sandbox "${name}" or production changed after the diff was read, so nothing was deployed. Run \`superwall deploy --dry-run\` to read it again.`,
      );
    }
    throw error;
  });

  const lock = readLock(superwallDir);
  const move = moveToProduction(
    lock,
    lock.sandboxes?.[name] ?? sandbox,
    productionIds(diff, deployment),
  );
  writeLock(superwallDir, lock);

  if (ctx.json) {
    ctx.output.data({
      sandbox: name,
      deployed: true,
      commit,
      ...diff,
      moved: move.moved,
      unmapped: move.unmapped,
    });
    return;
  }
  ctx.ui.success(
    `Deployed sandbox "${name}" to production${commit === undefined ? "" : ` at ${commit.slice(0, 7)}`}: ${plural(diff.changes.length, "change")}.`,
  );
  if (move.unmapped.length > 0) {
    ctx.ui.warn(
      `Superwall sent no production id for ${move.unmapped.join(", ")}, so superwall.lock still lacks them for production — \`superwall import\` there adopts them.`,
    );
  }
  ctx.ui.info("superwall.lock now tracks production's ids too — commit it.");
}
