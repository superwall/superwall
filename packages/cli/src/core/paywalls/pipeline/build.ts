import * as fs from "node:fs";
import * as path from "node:path";
import pc from "picocolors";
import { assetBaseUrl } from "@/core/paywalls/assets";
import { surfaceKey, type DeclaredPlatforms } from "@/core/paywalls/binding/targets";
import {
  resolveFramework,
  type Framework,
  type FrameworkProject,
  type FrameworkSurface,
} from "@/core/paywalls/project/framework";
import { formatTokenFinding, lintDesignTokens } from "@/core/paywalls/project/design-lint";
import { readLock } from "@/core/paywalls/project/lock";
import { collectProjectDeclarations, writeProjectTypes } from "@/core/paywalls/project/types";
import { VERSION } from "@/environment";
import type { CommandOutput } from "@/program/output";
import { ui } from "@/ui";
import { kb, optimizedSummary, took } from "./output";
import { parseIds, requireProject, resolveProjectDir, selectSurfaces, skippedDiagnostics } from "./selection";

const PLATFORMS = new Set(["ios", "android", "web"]);

export interface BuildOutcome {
  kind: FrameworkSurface["kind"];
  id: string;
  platform: string | null;
  file: string;
  bytes: number;
  snapshotId: string;
  teleportPages: string[];
}

export interface BuildSkip {
  kind: FrameworkSurface["kind"];
  id: string;
  platform: string;
}

export interface SurfacePlan {
  surface: FrameworkSurface;
  platforms: Array<string | undefined>;
  skipped: string[];
}

export interface BuildContext {
  output: CommandOutput;
  json: boolean;
}

export interface BuildInput {
  dir?: string;
  ids?: readonly string[];
  platforms?: readonly string[];
  out?: string;
  skipAssetOptimization?: boolean;
  load?: (dir: string) => Promise<Framework>;
}

export function parseBuildPlatforms(values: readonly string[]): Array<string | undefined> {
  const platforms = parseIds(values);
  for (const platform of platforms) {
    if (!PLATFORMS.has(platform)) {
      throw new Error(`Unknown platform "${platform}" — use ios, android or web.`);
    }
  }
  return platforms.length === 0 ? [undefined] : platforms;
}

export function planSurfaceBuilds(
  surfaces: readonly FrameworkSurface[],
  platforms: Array<string | undefined>,
  declared: DeclaredPlatforms,
): SurfacePlan[] {
  const plans = surfaces.map((surface) => {
    const ships = declared[surfaceKey(surface)];
    if (ships === undefined) return { surface, platforms, skipped: [] };
    return {
      surface,
      platforms: platforms.filter((platform) => platform === undefined || ships.includes(platform)),
      skipped: platforms.filter((platform): platform is string => platform !== undefined && !ships.includes(platform)),
    };
  });
  if (plans.length > 0 && plans.every((plan) => plan.platforms.length === 0)) {
    const requested = platforms.filter((platform) => platform !== undefined).join(", ");
    const ships = plans.map((plan) => {
      const listed = declared[surfaceKey(plan.surface)] ?? [];
      return `${surfaceKey(plan.surface)} ships to ${listed.length === 0 ? "no platform" : listed.join(", ")}`;
    });
    throw new Error(
      `Nothing to build for ${requested}: ${ships.join("; ")}. Build for one of those, or add ${requested} to platforms in config.ts.`,
    );
  }
  return plans;
}

export function unbuiltTeleportPages(surface: Pick<FrameworkSurface, "kind" | "id">, route: string): string {
  return `${surface.kind}/${surface.id} teleports from "${route}", but its teleport pages are pre-rendered per platform: run \`superwall build --id ${surface.id} --platform ios\` to build them.`;
}

export function teleportPageFile(file: string, key: string): string {
  return path.join(path.dirname(file), "teleport", `${key}.html`);
}

export function outputFile(
  out: string,
  surface: Pick<FrameworkSurface, "kind" | "id">,
  platform: string | undefined,
): string {
  return path.join(out, surface.kind, surface.id, ...(platform ? [platform] : []), "index.html");
}

function boundAssetBaseUrl(
  project: FrameworkProject,
  surface: FrameworkSurface,
  platform: string | undefined,
): string | undefined {
  if (platform === undefined) return undefined;
  const lock = readLock(project.superwallDir);
  const section = surface.kind === "paywall" ? lock.paywalls : lock.funnels;
  const applicationId = lock.apps[platform];
  if (section[surface.id]?.[platform] === undefined || applicationId === undefined) return undefined;
  return assetBaseUrl(applicationId);
}

export async function runBuildPipeline(context: BuildContext, options: BuildInput = {}): Promise<BuildOutcome[]> {
  const dir = resolveProjectDir(options.dir);
  const framework = await (options.load ?? resolveFramework)(dir);
  const project = requireProject(framework.discoverProject(dir), dir);
  const declarations = await collectProjectDeclarations(framework, project.root);
  writeProjectTypes(project, declarations.products);
  const surfaces = selectSurfaces(project, options.ids ?? []);
  const plans = planSurfaceBuilds(surfaces, parseBuildPlatforms(options.platforms ?? []), declarations.platforms);
  const out = path.resolve(options.out ?? path.join(project.superwallDir, ".superwall", "build"));

  context.output.render({ kind: "intro", text: `Superwall ${pc.dim(`v${VERSION}`)}` });
  for (const problem of skippedDiagnostics(project)) ui.warn(problem);
  for (const surface of surfaces) {
    for (const problem of surface.diagnostics ?? []) ui.warn(problem);
  }
  for (const finding of lintDesignTokens(project, surfaces)) ui.warn(formatTokenFinding(finding));

  const outcomes: BuildOutcome[] = [];
  const skipped: BuildSkip[] = [];
  const at = Date.now();
  for (const { surface, platforms, skipped: unshipped } of plans) {
    for (const platform of unshipped) {
      skipped.push({ kind: surface.kind, id: surface.id, platform });
      context.output.render({
        kind: "step",
        text: `${surface.kind}/${surface.id} skipped ${platform} ${pc.dim("· not in its platforms")}`,
      });
    }
    for (const platform of platforms) {
      const built = await framework.buildSnapshot(project, surface, {
        platform,
        assetBaseUrl: boundAssetBaseUrl(project, surface, platform),
        optimizeAssets: options.skipAssetOptimization !== true,
      });
      const file = outputFile(out, surface, platform);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, built.html);
      const pages = built.teleportPages ?? [];
      fs.rmSync(path.join(path.dirname(file), "teleport"), { recursive: true, force: true });
      for (const page of pages) {
        const pageFile = teleportPageFile(file, page.key);
        fs.mkdirSync(path.dirname(pageFile), { recursive: true });
        fs.writeFileSync(pageFile, page.html);
      }
      outcomes.push({
        kind: surface.kind,
        id: surface.id,
        platform: platform ?? null,
        file,
        bytes: built.bytes,
        snapshotId: built.snapshotId,
        teleportPages: pages.map((page) => page.key),
      });
      const teleport =
        pages.length === 0 ? "" : ` · ${pages.length} teleport ${pages.length === 1 ? "page" : "pages"}`;
      context.output.render({
        kind: "step",
        text: `${surface.kind}/${surface.id}${platform ? ` ${platform}` : ""} ${pc.dim(`${kb(built.bytes)} · ${built.snapshotId.slice(0, 8)}${teleport}`)} → ${path.relative(process.cwd(), file)}`,
      });
      const optimized = optimizedSummary(built.optimized);
      if (optimized !== undefined) context.output.render({ kind: "step", text: optimized });
      for (const warning of built.warnings ?? []) ui.warn(warning);
      if (platform === undefined && built.teleportRoute !== undefined) {
        ui.info(unbuiltTeleportPages(surface, built.teleportRoute));
      }
    }
  }
  context.output.render({
    kind: "outro",
    text: `${outcomes.length} ${outcomes.length === 1 ? "snapshot" : "snapshots"} built ${took(at)}`,
  });
  if (context.json) context.output.data({ builds: outcomes, skipped });
  return outcomes;
}
