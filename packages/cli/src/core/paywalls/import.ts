import type { CommandContext } from "@/program/command";
import { resolveProjectDir } from "@/core/paywalls/pipeline/selection";
import { sandboxFor } from "@/core/paywalls/project/branch";
import { resolveFramework } from "@/core/paywalls/project/framework";
import { readLock } from "@/core/paywalls/project/lock";
import { importResources, ImportError, type ImportKind } from "@/core/paywalls/resources/import";
import { productionProjectId } from "@/core/paywalls/sandbox";

export interface ImportCommandInput {
  dir?: string;
  kind?: string;
  id?: string;
  sandbox?: string;
}

export interface ImportSeams {
  superwallDir?: (dir: string | undefined) => Promise<string>;
  branch?: (dir: string) => Promise<string | undefined>;
}

async function locateSuperwallDir(dir: string | undefined): Promise<string> {
  const root = resolveProjectDir(dir);
  const framework = await resolveFramework(root);
  return framework.discoverProject(root).superwallDir;
}

const KINDS: readonly string[] = ["campaign", "product"];

export async function runImport(
  ctx: CommandContext<"required">,
  input: ImportCommandInput,
  seams: ImportSeams = {},
): Promise<void> {
  if (input.kind !== undefined && !KINDS.includes(input.kind)) {
    throw new ImportError(`Import takes "campaign" or "product", not "${input.kind}".`);
  }
  if (input.id !== undefined && input.kind === undefined) {
    throw new ImportError("Name what to import: `superwall import campaign <id>` or `superwall import product <id>`.");
  }
  const superwallDir = await (seams.superwallDir ?? locateSuperwallDir)(input.dir);
  const sandbox = await sandboxFor(superwallDir, input.sandbox, seams.branch);
  const lock = readLock(superwallDir);
  const environment = sandbox === undefined ? undefined : lock.sandboxes?.[sandbox];
  const apps = environment?.apps ?? lock.apps;
  if (Object.keys(apps).length === 0) {
    throw new ImportError("This project isn't bound to an app yet — `superwall push` binds it, then import can read its campaigns.");
  }
  const projectId = environment?.projectId ?? (await productionProjectId(ctx.api, apps));
  const report = await importResources(ctx.api, {
    superwallDir,
    sandbox,
    projectId,
    ...(input.kind === undefined ? {} : { kind: input.kind as ImportKind }),
    ...(input.id === undefined ? {} : { id: input.id }),
  });

  if (ctx.json) {
    ctx.output.data({ environment: sandbox ?? "production", ...report });
    return;
  }
  const where = sandbox === undefined ? "production" : `sandbox "${sandbox}"`;
  for (const entry of report.imported) {
    const platforms = entry.platforms === undefined ? "" : ` (${entry.platforms.join(", ")})`;
    ctx.ui.success(`Wrote ${entry.file}${platforms}`);
  }
  for (const entry of report.skipped) ctx.ui.warn(`Skipped ${entry.kind} ${entry.id}: ${entry.reason}`);
  if (report.imported.length === 0) {
    ctx.ui.info(`Nothing new to import from ${where}.`);
    return;
  }
  ctx.ui.info(`They now track ${where} in superwall.lock — \`superwall push\` keeps them in step, so commit the files and the lock.`);
}
