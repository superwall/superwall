import { statSync } from "node:fs";
import { resolve } from "node:path";
import fg from "fast-glob";
import { billingPlanOf, type PaywallProductRef, type VersionProduct } from "@/core/api/resources";
import type { FrameworkProject, FrameworkSurface } from "@/core/paywalls/project/framework";
import { LAYOUT_HINT } from "./output";

export function resolveProjectDir(dir: string | undefined): string {
  const [first] = resolveProjectDirs(dir === undefined ? [] : [dir]);
  return first ?? process.cwd();
}

export function resolveProjectDirs(dirs: readonly string[]): string[] {
  const list = dirs.filter((entry) => entry.length > 0);
  if (list.length === 0) return [process.cwd()];

  const expanded = list.flatMap((entry) => (entry.includes("*") ? expandGlob(entry) : [entry]));
  return [...new Set(expanded.map((entry) => resolve(entry)))];
}

function expandGlob(pattern: string): string[] {
  try {
    const posix = process.platform === "win32" ? pattern.replaceAll("\\", "/") : pattern;
    const cut = posix.lastIndexOf("/", posix.indexOf("*")) + 1;
    const literal = cut > 0 && isDirectory(posix.slice(0, cut));
    const base = resolve(literal ? posix.slice(0, cut) : ".");
    const rest = escapeLiterals(literal ? posix.slice(cut) : posix);
    const matches = fg.sync([rest, rest.replace(/\/\*\*\/?$/, "")], {
      cwd: base,
      absolute: true,
      onlyFiles: false,
      followSymbolicLinks: false,
      suppressErrors: true,
    });
    if (/^\*\*\/?$/.test(rest)) matches.push(base);
    return matches.filter(isDirectory).sort();
  } catch {
    return [pattern];
  }
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function escapeLiterals(pattern: string): string {
  return pattern.replace(/[?*+@!]\([^()]*\)|[()|]/g, (match) =>
    match.length > 1 ? match : `[${match}]`,
  );
}

export function requireProject(project: FrameworkProject, dir: string): FrameworkProject {
  if (!project.marker) {
    throw new Error(
      `Not a superwall project: ${dir}\n` +
        "Expected a package.json here (or in superwall/) that depends on superwall.",
    );
  }
  if (project.packageName === "superwall") {
    throw new Error(
      `${project.superwallDir}/package.json is named "superwall".\n` +
        'Node resolves every bare `import "superwall"` inside a package to that package ' +
        "itself, so the framework can never load. Rename it to your project's name.",
    );
  }
  return project;
}

export function parseIds(values: readonly string[]): string[] {
  return values
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function skippedDiagnostics(project: FrameworkProject): string[] {
  const owned = new Set(project.surfaces.flatMap((surface) => surface.diagnostics ?? []));
  return project.diagnostics.filter((diagnostic) => !owned.has(diagnostic));
}

function skippedReport(skipped: readonly string[]): string {
  if (skipped.length === 0) return "";
  const count = skipped.length === 1 ? "1 directory was" : `${skipped.length} directories were`;
  return `\n\n${count} skipped:\n${skipped.join("\n")}`;
}

export function selectSurfaces(
  project: FrameworkProject,
  ids: readonly string[],
): FrameworkSurface[] {
  const wanted = parseIds(ids);
  const known = project.surfaces.map((surface) => surface.id).join(", ");
  const skipped = skippedDiagnostics(project);

  if (wanted.length === 0) {
    if (project.surfaces.length === 0) {
      throw new Error(`No paywalls or funnels found — ${LAYOUT_HINT}.${skippedReport(skipped)}`);
    }
    return [...project.surfaces];
  }

  const selected: FrameworkSurface[] = [];
  for (const id of wanted) {
    const matches = project.surfaces.filter((surface) => surface.id === id);
    if (matches.length === 0) {
      throw new Error(
        `No paywall or funnel named "${id}"` +
          (known ? ` — this project has: ${known}.` : ` — ${LAYOUT_HINT}.`) +
          skippedReport(skipped),
      );
    }
    if (matches.length > 1) {
      const kinds = matches.map((surface) => `${surface.kind}/${surface.id}`).join(" and ");
      throw new Error(`"${id}" is ambiguous — this project has ${kinds}.`);
    }
    const surface = matches[0];
    if (surface && !selected.includes(surface)) selected.push(surface);
  }
  return selected;
}

export function requireClean(
  surfaces: readonly FrameworkSurface[],
  skipped: readonly string[] = [],
): void {
  const problems = [...skipped, ...surfaces.flatMap((surface) => surface.diagnostics ?? [])];
  if (problems.length === 0) return;
  throw new Error(
    [...problems, "", "Publishing is immutable — fix these first, then push again."].join("\n"),
  );
}

export function storesDiffer(
  products: readonly VersionProduct[],
  live: readonly PaywallProductRef[] | undefined,
  comparePlans = true,
): boolean {
  return products.some((product) => {
    const pushed = live?.find(
      (ref) => ref.reference === product.reference_name && ref.identifier === product.identifier,
    );
    if (pushed === undefined) return false;
    if (pushed.store !== undefined && pushed.store !== product.store) return true;
    return comparePlans && pushed.billingPlan !== billingPlanOf(product.billing_plan_type);
  });
}

export function needsWork(
  built: string,
  pushed: string | undefined,
  live: string | undefined,
): boolean {
  return built !== pushed && built !== live;
}
