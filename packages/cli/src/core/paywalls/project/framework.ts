import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  AppScheme,
  Samples,
  StudioActionName,
  StudioActionProgress,
  StudioActionResult,
  StudioScreenshot,
  StudioStatus,
  StudioUpdate,
} from "@superwall/studio/contract";

interface FrameworkRoute {
  name: string;
  file: string;
}

export interface FrameworkSurface {
  kind: "paywall" | "funnel";
  id: string;
  dir: string;
  configFile: string;
  routes: FrameworkRoute[];
  diagnostics?: string[];
}

type ProjectMarker = "package.json";

export interface FrameworkProject {
  root: string;
  superwallDir: string;
  marker?: ProjectMarker;
  packageName?: string;
  surfaces: FrameworkSurface[];
  diagnostics: string[];
}

interface BuiltSnapshotAsset {
  fileName: string;
  sha256: string;
  bytes: number;
  mime: string;
  path: string;
}

type PaywallPresentationStyle =
  | { type: "FULLSCREEN" | "MODAL" | "PUSH" | "NO_ANIMATION" }
  | { type: "DRAWER"; height: number; corner_radius: number }
  | { type: "POPUP"; width: number; height: number; corner_radius: number };

export interface PaywallSettings {
  presentation_style: PaywallPresentationStyle;
  feature_gating: "gated" | "non_gated";
  on_device_cache: boolean;
  scroll_enabled: boolean;
  game_controller_enabled: boolean;
  introductory_offer_eligibility?: "automatic" | "always_eligible" | "always_ineligible";
  web_checkout_destination?: "EXTERNAL" | "PAYWALL_EMBEDDED" | "PAYWALL_APPLE_PAY";
  background_color_hex?: string;
  dark_background_color_hex?: string;
}

export interface BuiltSnapshot {
  name: string;
  products?: Record<string, string>;
  billingPlans?: Record<string, "monthly" | "upFront">;
  checkout?: string;
  background?: { light: string; dark?: string };
  settings?: PaywallSettings;
  locales?: string[];
  snapshotId: string;
  html: string;
  bytes: number;
  htmlFile: string;
  assets?: BuiltSnapshotAsset[];
  assetBytes?: number;
  externalSources?: string[];
  teleportRoute?: string;
  teleportPages?: BuiltTeleportPage[];
  warnings?: string[];
}

export interface BuiltTeleportPage {
  key: string;
  html: string;
}

export interface BuildOptions {
  assetBaseUrl?: string;
  platform?: string;
  catalogue?: Record<string, Record<string, unknown>>;
  stores?: Record<string, readonly string[]>;
}

interface PreviewServerHandle {
  resolvedUrls?: { local: string[]; network: string[] } | null;
}

export type {
  AppScheme,
  Samples,
  StudioActionName,
  StudioActionProgress,
  StudioActionResult,
  StudioScreenshot,
  StudioStatus,
} from "@superwall/studio/contract";

export interface StudioActions {
  appScheme?(): Promise<AppScheme>;
  screenshots?(surface: FrameworkSurface): Promise<StudioScreenshot[] | undefined>;
  screenshot?(surface: FrameworkSurface): Promise<string | undefined>;
  samples?(surface?: FrameworkSurface, platform?: string): Promise<Samples>;
  run(
    action: StudioActionName,
    surface: FrameworkSurface,
    onProgress?: StudioActionProgress,
    options?: { version?: number },
  ): Promise<StudioActionResult>;
  status(surface: FrameworkSurface): Promise<StudioStatus>;
  update?(): StudioUpdate | undefined;
}

export interface Framework {
  discoverProject(root: string): FrameworkProject;
  buildSnapshot(
    project: FrameworkProject,
    surface: FrameworkSurface,
    options?: BuildOptions,
  ): Promise<BuiltSnapshot>;
  startPreviewServer(
    roots: string | readonly string[],
    options: { port: number; host?: string; platformStylesheet?: string; studio?: StudioActions },
  ): Promise<PreviewServerHandle>;
  studioProject?(root: string): Promise<{
    surfaces: {
      kind?: string;
      id?: string;
      products: Record<string, string>;
      productIds?: Record<string, string[]>;
      platforms?: string[];
    }[];
  }>;
}

export const IGNORE_WORKSPACE_INSTALL = "pnpm install --ignore-workspace";

export function pnpmWorkspaceAbove(dir: string): boolean {
  let current = dirname(resolve(dir));
  while (!existsSync(join(current, "pnpm-workspace.yaml"))) {
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
  return true;
}

export class FrameworkNotFoundError extends Error {
  constructor(dir: string) {
    const project = existsSync(join(dir, "superwall", "package.json"))
      ? join(dir, "superwall")
      : dir;
    super(
      `No superwall framework found from ${dir}.\n` +
        "Install it in the project (`npm i superwall` / `bun add superwall`) " +
        "and make sure you run this inside a project with a superwall/ directory." +
        (pnpmWorkspaceAbove(project)
          ? `\nA pnpm workspace above ${project} skips a project it does not list: run \`${IGNORE_WORKSPACE_INSTALL}\` there.`
          : ""),
    );
  }
}

const ESBUILD_STOPPED = "The service was stopped";

function esbuildLocation(frameworkDir: string): string {
  try {
    const tsx = createRequire(join(frameworkDir, "package.json")).resolve("tsx/package.json");
    const manifest = createRequire(tsx).resolve("esbuild/package.json");
    const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version?: unknown };
    const binary = `@esbuild/${process.platform}-${process.arch}`;
    return `esbuild ${typeof version === "string" ? version : "(unknown version)"} at ${dirname(manifest)}, binary from ${binary}`;
  } catch {
    return "esbuild not found next to the project's tsx";
  }
}

export class FrameworkLoadError extends Error {
  constructor(cwd: string, frameworkDir: string, reason: string) {
    const project = existsSync(join(cwd, "superwall", "package.json"))
      ? join(cwd, "superwall")
      : cwd;
    super(
      `The TypeScript loader (esbuild, run through tsx) couldn't start, so the superwall framework didn't load: ${reason}\n` +
        "esbuild prints the reason it stopped on the line above this one.\n" +
        `Reinstall the project's dependencies: delete ${join(project, "node_modules")} and run its install again (\`npm install\`, \`bun install\`, …).\n` +
        `Running inside a sandbox? It must allow running node_modules/@esbuild/${process.platform}-${process.arch}/bin/esbuild.\n` +
        `Node ${process.version}; ${esbuildLocation(frameworkDir)}.`,
    );
  }
}

async function importSubpath(
  cwd: string,
  packageDir: string,
  subpath: string,
): Promise<Record<string, unknown>> {
  const require = createRequire(join(packageDir, "package.json"));
  try {
    return await import(pathToFileURL(require.resolve(subpath)).href);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(ESBUILD_STOPPED)) {
      throw new FrameworkLoadError(cwd, packageDir, error.message);
    }
    throw error;
  }
}

function fn<T>(mod: Record<string, unknown>, name: string, subpath: string): T {
  const candidate = mod[name];
  if (typeof candidate !== "function") {
    throw new Error(
      `This project's superwall version does not export ${name} from ${subpath} — ` +
        "update the project's superwall dependency.",
    );
  }
  return candidate as T;
}

export function resolveFrameworkDir(cwd: string): string {
  for (const anchor of [join(cwd, "superwall", "package.json"), join(cwd, "package.json")]) {
    try {
      return join(createRequire(anchor).resolve("superwall/package.json"), "..");
    } catch {
      continue;
    }
  }
  throw new FrameworkNotFoundError(cwd);
}

export function frameworkVersion(cwd: string): string {
  try {
    const { version } = JSON.parse(
      readFileSync(join(resolveFrameworkDir(cwd), "package.json"), "utf8"),
    ) as { version?: unknown };
    if (typeof version === "string" && version !== "") return version;
  } catch {
    return "unknown";
  }
  return "unknown";
}

export async function resolveFramework(cwd: string): Promise<Framework> {
  const dir = resolveFrameworkDir(cwd);

  const [discover, build, preview] = await Promise.all([
    importSubpath(cwd, dir, "superwall/discover"),
    importSubpath(cwd, dir, "superwall/build"),
    importSubpath(cwd, dir, "superwall/preview"),
  ]);

  const studioProject =
    typeof preview.buildStudioProject === "function"
      ? (preview.buildStudioProject as Framework["studioProject"])
      : undefined;

  return {
    discoverProject: fn(discover, "discoverProject", "superwall/discover"),
    buildSnapshot: fn(build, "buildSnapshot", "superwall/build"),
    startPreviewServer: fn(preview, "startPreviewServer", "superwall/preview"),
    studioProject,
  };
}
