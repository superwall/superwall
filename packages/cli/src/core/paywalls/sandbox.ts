import type { CommandContext } from "@/program/command";
import { ApiError, type SuperwallApi } from "@/core/api/client";
import {
  createSandbox,
  deleteSandbox,
  listProjects,
  listSandboxes,
  platformLabel,
  type Sandbox,
} from "@/core/api/resources";
import { PLATFORMS, platformFor, resolveApps } from "@/core/paywalls/binding/apps";
import { pickApplicationOption } from "@/core/paywalls/pickers/application";
import { currentBranch } from "@/core/paywalls/project/branch";
import { locateSuperwallDir } from "@/core/paywalls/project/locate";
import {
  readLock,
  removeSandbox,
  writeSandbox,
  type SandboxState,
} from "@/core/paywalls/project/lock";

export class SandboxError extends Error {}

export interface SandboxSeams {
  superwallDir?: (dir: string | undefined) => Promise<string>;
  branch?: (dir: string) => Promise<string | undefined>;
}

async function nameOf(
  given: string | undefined,
  superwallDir: string,
  seams: SandboxSeams,
): Promise<string> {
  const name = given?.trim();
  if (name) return name;
  const branch = await (seams.branch ?? currentBranch)(superwallDir);
  if (branch) return branch;
  throw new SandboxError(
    "Not on a git branch, so there is no sandbox name to use — name it: `superwall sandbox create <name>`.",
  );
}

export async function productionProjectId(
  api: SuperwallApi,
  apps: Record<string, string>,
): Promise<string> {
  const ids = new Set(Object.values(apps));
  const owners = (await listProjects(api)).filter((project) => {
    const held = new Set((project.applications ?? []).map((application) => String(application.id)));
    return [...ids].every((id) => held.has(id));
  });
  const [only, ...rest] = owners;
  if (only === undefined) {
    throw new SandboxError(
      "No project your account reaches holds the apps in superwall.lock — check `superwall apps list`, or log in to the right account.",
    );
  }
  if (rest.length > 0) {
    throw new SandboxError(
      `The apps in superwall.lock belong to ${owners.length} projects — a sandbox branches one project. Bind apps of one project in superwall.lock.`,
    );
  }
  return String(only.id);
}

export function sandboxState(sandbox: Sandbox, apps: Record<string, string>): SandboxState {
  const bound: Record<string, string> = {};
  const keys: Record<string, string> = {};
  const claim = (
    platform: string | undefined,
    application: (typeof sandbox.applications)[number],
  ): void => {
    if (platform === undefined || platform in bound) return;
    bound[platform] = application.id;
    if (application.publicApiKey !== undefined) keys[platform] = application.publicApiKey;
  };
  for (const application of sandbox.applications) {
    if (application.sandboxOf === undefined) continue;
    claim(platformFor(apps, application.sandboxOf), application);
  }
  for (const application of sandbox.applications) {
    if (
      application.sandboxOf !== undefined &&
      platformFor(apps, application.sandboxOf) !== undefined
    )
      continue;
    claim(
      PLATFORMS.find((known) => known === application.platform),
      application,
    );
  }
  return {
    id: sandbox.id,
    projectId: sandbox.sandboxProjectId,
    ...(sandbox.createdAt === undefined ? {} : { createdAt: sandbox.createdAt }),
    apps: bound,
    keys,
    paywalls: {},
    funnels: {},
  };
}

const appLines = (sandbox: SandboxState): string[] =>
  Object.entries(sandbox.apps).map(([platform, id]) => {
    const key = sandbox.keys[platform];
    return `${platformLabel(platform)} app ${id}${key === undefined ? "" : `, public key ${key}`}`;
  });

export interface CreateInput {
  dir?: string;
  name?: string;
}

export async function runSandboxCreate(
  ctx: CommandContext<"required">,
  input: CreateInput,
  seams: SandboxSeams = {},
): Promise<void> {
  const superwallDir = await (seams.superwallDir ?? locateSuperwallDir)(input.dir);
  const name = await nameOf(input.name, superwallDir, seams);
  const lockedSandboxes = readLock(superwallDir).sandboxes;
  const known =
    lockedSandboxes !== undefined && Object.hasOwn(lockedSandboxes, name)
      ? lockedSandboxes[name]
      : undefined;
  if (known) {
    if (ctx.json) ctx.output.data({ name, created: false, ...known });
    else
      ctx.ui.list({
        items: [
          {
            label: `Sandbox "${name}" already exists`,
            meta: `id ${known.id}`,
            children: appLines(known).map((label) => ({ label })),
          },
        ],
      });
    return;
  }

  const apps = await resolveApps({
    api: ctx.api,
    superwallDir,
    pickApplication: ctx.interactive ? pickApplicationOption : undefined,
  });
  const projectId = await productionProjectId(ctx.api, apps);
  let adopted = false;
  const sandbox = await createSandbox(ctx.api, projectId, name).catch(async (error: unknown) => {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    const existing = (await listSandboxes(ctx.api, projectId)).find(
      (candidate) => candidate.name === name,
    );
    if (existing === undefined) throw error;
    adopted = true;
    return existing;
  });
  const state = sandboxState(sandbox, apps);
  writeSandbox(superwallDir, name, state);

  if (ctx.json) {
    ctx.output.data({ name, created: !adopted, ...state });
    return;
  }
  ctx.ui.success(
    adopted
      ? `Sandbox "${name}" already existed on Superwall; it is now recorded in superwall.lock.`
      : `Created sandbox "${name}": a copy of the project's apps, products, paywalls and campaigns.`,
  );
  ctx.ui.list({ items: appLines(state).map((label) => ({ label })) });
  ctx.ui.info(
    `It is in superwall.lock — commit it. On the git branch "${name}", push, publish and promote go to this sandbox, never to production.`,
  );
}

export interface ListInput {
  dir?: string;
}

interface ListedSandbox {
  name: string;
  id: string;
  createdAt?: string;
  current: boolean;
  inLock: boolean;
  onSuperwall: boolean;
  stale?: boolean;
  lockedId?: string;
  apps: Record<string, string>;
}

export async function runSandboxList(
  ctx: CommandContext<"required">,
  input: ListInput,
  seams: SandboxSeams = {},
): Promise<void> {
  const superwallDir = await (seams.superwallDir ?? locateSuperwallDir)(input.dir);
  const lock = readLock(superwallDir);
  if (Object.keys(lock.apps).length === 0) {
    throw new SandboxError(
      "This project isn't bound to an app yet — `superwall push` binds it, then sandboxes branch it.",
    );
  }
  const branch = await (seams.branch ?? currentBranch)(superwallDir);
  const remote = await listSandboxes(ctx.api, await productionProjectId(ctx.api, lock.apps));
  const tracked = lock.sandboxes ?? {};
  const listed: ListedSandbox[] = remote.map((sandbox) => ({
    name: sandbox.name,
    id: sandbox.id,
    ...(sandbox.createdAt === undefined ? {} : { createdAt: sandbox.createdAt }),
    current: sandbox.name === branch,
    inLock: Object.hasOwn(tracked, sandbox.name),
    onSuperwall: true,
    ...(Object.hasOwn(tracked, sandbox.name) && tracked[sandbox.name]?.id !== sandbox.id
      ? { stale: true, lockedId: tracked[sandbox.name]?.id }
      : {}),
    apps: sandboxState(sandbox, lock.apps).apps,
  }));
  for (const [name, sandbox] of Object.entries(tracked)) {
    if (listed.some((entry) => entry.name === name)) continue;
    listed.push({
      name,
      id: sandbox.id,
      current: name === branch,
      inLock: true,
      onSuperwall: false,
      apps: sandbox.apps,
    });
  }

  if (ctx.json) {
    ctx.output.data({ data: listed });
    return;
  }
  ctx.ui.list({
    empty:
      "No sandboxes yet — `superwall sandbox create` branches the project for the current git branch.",
    items: listed.map((entry) => ({
      label: entry.name,
      ...(entry.current ? { badge: "current" } : {}),
      meta: [
        `id ${entry.id}`,
        ...(entry.createdAt === undefined ? [] : [`created ${entry.createdAt}`]),
        ...(entry.onSuperwall ? [] : ["gone from Superwall"]),
        ...(entry.inLock ? [] : ["not in superwall.lock"]),
        ...(entry.stale
          ? [
              `superwall.lock still points at ${entry.lockedId} — push and deploy use that one; \`superwall sandbox delete "${entry.name}"\` then \`superwall sandbox create "${entry.name}"\` adopts this one`,
            ]
          : []),
      ].join(", "),
    })),
  });
}

export interface DeleteInput {
  dir?: string;
  name?: string;
  yes: boolean;
}

export async function runSandboxDelete(
  ctx: CommandContext<"required">,
  input: DeleteInput,
  seams: SandboxSeams = {},
): Promise<void> {
  const superwallDir = await (seams.superwallDir ?? locateSuperwallDir)(input.dir);
  const name = await nameOf(input.name, superwallDir, seams);
  const lock = readLock(superwallDir);
  let id =
    lock.sandboxes !== undefined && Object.hasOwn(lock.sandboxes, name)
      ? lock.sandboxes[name]?.id
      : undefined;
  if (id === undefined && Object.keys(lock.apps).length > 0) {
    const remote = await listSandboxes(ctx.api, await productionProjectId(ctx.api, lock.apps));
    id = remote.find((sandbox) => sandbox.name === name)?.id;
  }
  if (id === undefined) {
    throw new SandboxError(
      `There is no sandbox "${name}" — \`superwall sandbox list\` shows them.`,
    );
  }

  if (!input.yes) {
    if (!ctx.interactive) {
      throw new SandboxError(
        `Deleting sandbox "${name}" drops every change made in it. Pass --yes to go ahead.`,
      );
    }
    const confirmed = await ctx.ui.confirm({
      message: `Delete sandbox "${name}"? Every change made in it is dropped; production is untouched.`,
      initial: false,
    });
    if (!confirmed) {
      ctx.ui.outro("Nothing was deleted.");
      return;
    }
  }

  let gone = false;
  await deleteSandbox(ctx.api, id).catch((error: unknown) => {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    gone = true;
  });
  removeSandbox(superwallDir, name);
  if (ctx.json) {
    ctx.output.data({ name, id, deleted: !gone });
    return;
  }
  ctx.ui.success(
    gone
      ? `Sandbox "${name}" was already gone from Superwall; removed it from superwall.lock.`
      : `Deleted sandbox "${name}" and removed it from superwall.lock.`,
  );
}
