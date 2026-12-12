import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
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

export interface ProductDefinitionShape {
  identifier: string;
  store: "app_store" | "play_store" | "stripe" | "custom";
  name?: string;
  price?: { amount: number; currency: string };
  subscription?: { period: "day" | "week" | "month" | "year"; periodCount?: number; trialDays?: number };
  entitlements: readonly string[];
}

export interface CampaignDefinitionShape {
  name?: string;
  notes?: string;
  platforms?: readonly ("ios" | "android" | "web")[];
  placements: readonly (string | { event: string; enabled?: boolean })[];
  audiences: readonly {
    id: string;
    name?: string;
    enabled?: boolean;
    rule?: unknown;
    optimization?: "none" | "ucb1_bandit";
    frequencyLimit?: number;
    variants: readonly ({ paywall: string; percentage: number } | { holdout: true; percentage: number })[];
  }[];
}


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
    options: {
      port: number;
      host?: string;
      platformStylesheet?: string;
      studio?: StudioActions;
      onProjectChange?: (root: string) => Promise<void>;
    },
  ): Promise<PreviewServerHandle>;
  loadResources?(project: FrameworkProject): Promise<{
    diagnostics: string[];
    campaigns?: { id: string; definition: CampaignDefinitionShape }[];
    products?: { name: string; definition: ProductDefinitionShape }[];
  }>;
  studioProject?(root: string): Promise<{
    surfaces: {
      kind?: string;
      id?: string;
      products: Record<string, string>;
      productIds?: Record<string, string[]>;
      platforms?: string[];
      configFailed?: boolean;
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

type EsbuildInstall = { dir: string; version: string; binaryVersion: string | undefined };

function readVersion(manifest: string): string {
  const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version?: unknown };
  return typeof version === "string" ? version : "(unknown version)";
}

function esbuildInstall(frameworkDir: string, binaryPackage: string): EsbuildInstall | undefined {
  try {
    const tsx = createRequire(join(frameworkDir, "package.json")).resolve("tsx/package.json");
    const manifest = createRequire(tsx).resolve("esbuild/package.json");
    let binaryVersion: string | undefined;
    try {
      binaryVersion = readVersion(createRequire(manifest).resolve(`${binaryPackage}/package.json`));
    } catch {
      binaryVersion = undefined;
    }
    return { dir: dirname(manifest), version: readVersion(manifest), binaryVersion };
  } catch {
    return undefined;
  }
}

function installRoot(frameworkDir: string): string | undefined {
  for (let current = frameworkDir; dirname(current) !== current; current = dirname(current)) {
    if (basename(current) !== "node_modules") continue;
    const store = dirname(dirname(current));
    return [".pnpm", ".bun"].includes(basename(store)) ? dirname(store) : current;
  }
  return undefined;
}

function stopCause(esbuild: EsbuildInstall | undefined, binaryPackage: string): string {
  const override = process.env.ESBUILD_BINARY_PATH;
  if (override) {
    return `ESBUILD_BINARY_PATH is set, so tsx ran ${override} instead of the installed esbuild binary: unset it or point it at a working one.`;
  }
  if (esbuild === undefined) return "The CLI couldn't find the esbuild the project's tsx loads.";
  if (esbuild.binaryVersion === undefined) {
    return `esbuild ${esbuild.version} is installed without its binary package, ${binaryPackage}.`;
  }
  if (esbuild.binaryVersion !== esbuild.version) {
    return `esbuild ${esbuild.version} is installed with ${binaryPackage} ${esbuild.binaryVersion}: the two must be the same version.`;
  }
  return `esbuild and ${binaryPackage} are both ${esbuild.version}, so the binary was most likely stopped from running, for example by a sandbox.`;
}

export class FrameworkLoadError extends Error {
  constructor(frameworkDir: string, reason: string) {
    const binaryPackage = `@esbuild/${process.platform}-${process.arch}`;
    const esbuild = esbuildInstall(frameworkDir, binaryPackage);
    const root = installRoot(frameworkDir);
    super(
      `The TypeScript loader (esbuild, run through tsx) couldn't start, so the superwall framework didn't load: ${reason}\n` +
        `${stopCause(esbuild, binaryPackage)}\n` +
        (root === undefined
          ? `superwall was loaded from ${frameworkDir}, outside any node_modules: reinstall the dependencies of the project that links it.\n`
          : `Reinstall the dependencies superwall was loaded from: delete ${root} and run the install again in ${dirname(root)} (\`npm install\`, \`bun install\`, …).\n`) +
        `Running inside a sandbox? It must allow running node_modules/${binaryPackage}/bin/esbuild.\n` +
        `Node ${process.version}` +
        (esbuild === undefined
          ? "."
          : `; esbuild ${esbuild.version} at ${esbuild.dir}, binary from ${binaryPackage}${esbuild.binaryVersion === undefined ? " (not installed)" : ` ${esbuild.binaryVersion}`}.`),
    );
  }
}

async function importSubpath(
  packageDir: string,
  subpath: string,
): Promise<Record<string, unknown>> {
  const require = createRequire(join(packageDir, "package.json"));
  try {
    return await import(pathToFileURL(require.resolve(subpath)).href);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(ESBUILD_STOPPED)) {
      throw new FrameworkLoadError(packageDir, error.message);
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
    importSubpath(dir, "superwall/discover"),
    importSubpath(dir, "superwall/build"),
    importSubpath(dir, "superwall/preview"),
  ]);

  const studioProject =
    typeof preview.buildStudioProject === "function"
      ? (preview.buildStudioProject as Framework["studioProject"])
      : undefined;

  const loadResources =
    typeof build.loadResources === "function"
      ? (build.loadResources as Framework["loadResources"])
      : undefined;

  return {
    discoverProject: fn(discover, "discoverProject", "superwall/discover"),
    buildSnapshot: fn(build, "buildSnapshot", "superwall/build"),
    startPreviewServer: fn(preview, "startPreviewServer", "superwall/preview"),
    loadResources,
    studioProject,
  };
}
