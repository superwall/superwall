import * as path from "node:path";
import { paywallSettingsOf, type PaywallSettings } from "../build/settings";
import { importDefault } from "../config/load";
import { localesOf } from "../config/messages";
import type { PaywallDefinition } from "../config";
import { normalizePlatform, productIdFor, productIdsOf } from "@superwall/runtime";
import { DEFAULT_PARAMS, DEFAULT_USER, defaultDevice } from "@superwall/host/defaults";
import { discoverProject } from "../discover";
import { firstBinding, isScreenOrigin, originOf, readLock, type SurfaceOrigin } from "../lock";
import type { OriginSafeArea, OriginSafeAreaReader } from "./origin";

export type ConfigLoader = (file: string) => Promise<PaywallDefinition | undefined>;

export type StudioProjectOptions = { readOriginSafeArea?: OriginSafeAreaReader };

export type StudioSurfaceOrigin = SurfaceOrigin & { safeArea?: OriginSafeArea };

export type StudioSurfacePayload = {
  kind: "paywall" | "funnel";
  id: string;
  label?: string;
  project?: string;
  routes: string[];
  locales: string[];
  products: Record<string, string>;
  productIds: Record<string, string[]>;
  settings: PaywallSettings;
  platforms?: string[];
  configFailed?: boolean;
  paywallId?: string;
  origin?: StudioSurfaceOrigin;
  editedAt?: string;
};

const declaredPlatforms = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : undefined;

export type StudioProjectPayload = {
  title: string;
  surfaces: StudioSurfacePayload[];
  diagnostics: string[];
};

export type SampleDefaults = typeof SAMPLE_DEFAULTS;

export type StudioProjectEntry = { slug: string; title: string };

export const SAMPLE_DEFAULTS: {
  device: Record<string, unknown>;
  user: Record<string, unknown>;
  params: Record<string, unknown>;
} = {
  device: defaultDevice(),
  user: DEFAULT_USER,
  params: DEFAULT_PARAMS,
};

const withSafeArea = async (
  origin: SurfaceOrigin | undefined,
  readOriginSafeArea: OriginSafeAreaReader | undefined,
): Promise<StudioSurfaceOrigin | undefined> => {
  if (origin === undefined || readOriginSafeArea === undefined || isScreenOrigin(origin)) {
    return origin;
  }
  return { ...origin, safeArea: await readOriginSafeArea(origin.url) };
};

export const buildStudioProject = async (
  projectRoot: string,
  loadConfig: ConfigLoader = importDefault,
  options: StudioProjectOptions = {},
): Promise<StudioProjectPayload> => {
  const project = discoverProject(projectRoot);
  const lock = readLock(project.superwallDir);

  const surfaces = await Promise.all(
    project.surfaces.map(async (surface): Promise<StudioSurfacePayload> => {
      const definition = await loadConfig(surface.configFile);

      const binding =
        surface.kind === "paywall" ? lock.paywalls[surface.id] : lock.funnels[surface.id];
      const bound = Object.keys(lock.apps);
      const platforms =
        declaredPlatforms(definition?.platforms) ?? (bound.length > 0 ? bound : undefined);
      const platform = normalizePlatform(platforms?.[0]);
      const slots = Object.entries(definition?.products ?? {});
      const origin = await withSafeArea(
        originOf(lock, surface.kind, surface.id),
        options.readOriginSafeArea,
      );

      const label = typeof definition?.name === "string" ? definition.name.trim() : "";

      return {
        kind: surface.kind,
        id: surface.id,
        ...(label === "" ? {} : { label }),
        routes: surface.routes.map((route) => route.name),
        locales: localesOf(project, surface, definition),
        products: Object.fromEntries(
          slots.map(([reference, input]) => [
            reference,
            productIdFor(input, platform) ?? productIdFor(input) ?? reference,
          ]),
        ),
        productIds: Object.fromEntries(
          slots.map(([reference, input]) => [reference, productIdsOf(input)]),
        ),
        settings: paywallSettingsOf(definition, platform),
        ...(platforms === undefined ? {} : { platforms }),
        ...(surface.configFile !== undefined && definition === undefined
          ? { configFailed: true }
          : {}),
        paywallId: firstBinding(binding)?.paywallId,
        ...(origin === undefined ? {} : { origin }),
      };
    }),
  );

  return {
    title: path.basename(project.root),
    surfaces,
    diagnostics: project.diagnostics,
  };
};

export const buildStudioProjects = async (
  entries: readonly { slug: string; root: string }[],
  loadConfig: ConfigLoader = importDefault,
  options: StudioProjectOptions = {},
): Promise<StudioProjectPayload & { projects: StudioProjectEntry[]; samples: SampleDefaults }> => {
  const built = await Promise.all(
    entries.map(async (entry) => ({
      slug: entry.slug,
      payload: await buildStudioProject(entry.root, loadConfig, options),
    })),
  );

  const only = built.length === 1 ? built[0] : undefined;
  if (only) {
    return {
      ...only.payload,
      projects: [{ slug: only.slug, title: only.payload.title }],
      samples: SAMPLE_DEFAULTS,
    };
  }

  return {
    title: `${built.length} projects`,
    projects: built.map((one) => ({ slug: one.slug, title: one.payload.title })),
    samples: SAMPLE_DEFAULTS,
    surfaces: built.flatMap((one) =>
      one.payload.surfaces.map((surface) => ({ ...surface, project: one.slug })),
    ),
    diagnostics: built.flatMap((one) => one.payload.diagnostics),
  };
};
