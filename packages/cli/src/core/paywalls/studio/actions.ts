import { ApiError, type SuperwallApi } from "@/core/api/client";
import type { ReturnLink } from "@superwall/studio/contract";
import {
  listApplications,
  type Application,
  promotePaywallVersion,
  pushPaywallVersion,
  versionProducts,
} from "@/core/api/resources";
import { assetBaseUrl, requireAssets, syncAssets } from "@/core/paywalls/assets";
import { resolveApps } from "@/core/paywalls/binding/apps";
import { resolveBinding } from "@/core/paywalls/binding/binding";
import {
  planTargets,
  surfaceKey,
  wantedPlatforms,
  type SurfaceTarget,
} from "@/core/paywalls/binding/targets";
import {
  listApplicationCatalogue,
  listProjectCatalogue,
  productListings,
  projectForApplication,
} from "@/core/paywalls/products";
import {
  frameworkVersion,
  type Framework,
  type FrameworkProject,
  type FrameworkSurface,
  type StudioActions,
  type StudioScreenshot,
} from "@/core/paywalls/project/framework";
import { readLock } from "@/core/paywalls/project/lock";
import { readPaymentDomains } from "@/core/paywalls/studio/paymentDomains";
import {
  appScheme,
  detectAppTransportSecurity,
  schemeSearchRoots,
} from "@/core/paywalls/project/scheme";
import { requireApi } from "@/core/paywalls/project/session";
import { collectProjectDeclarations } from "@/core/paywalls/project/types";
import { warnNotPortable } from "@/core/paywalls/source/portability";
import { collectSourceFiles } from "@/core/paywalls/source/source";
import { pushSource } from "@/core/paywalls/source/source-push";
import { resolveUpdate } from "@/core/support/upgrade";
import { VERSION } from "@/environment";

type Sample = { properties?: Record<string, unknown>; live?: boolean };

type PreviewPage = {
  url?: string;
  kind?: string;
  page_index?: number;
  page_name?: string | null;
  app_store_image?: { url?: string } | null;
};

type PreviewImages = {
  status?: string;
  pages?: PreviewPage[];
  apple_review_image?: { url?: string; page_index?: number } | null;
};

const resolveScreenshots = (session: PreviewImages): StudioScreenshot[] => {
  const pages = session.pages ?? [];
  const reviewUrl = session.apple_review_image?.url;
  const regular = pages.filter((page) => page.kind !== "overlay");
  const reviewed =
    reviewUrl === undefined
      ? undefined
      : ([...regular]
          .reverse()
          .find((page) => page.page_index === session.apple_review_image?.page_index) ??
        regular.at(-1));
  const hosts = new Map<number | undefined, { label: string; overlays: number }>();
  const shots: StudioScreenshot[] = [];
  let ordinal = 0;

  for (const page of pages) {
    const url = page.app_store_image?.url ?? (page === reviewed ? reviewUrl : page.url);
    if (page.kind === "overlay") {
      const host = hosts.get(page.page_index) ?? {
        label: `Page ${(page.page_index ?? 0) + 1}`,
        overlays: 0,
      };
      host.overlays += 1;
      hosts.set(page.page_index, host);
      const label = page.page_name?.trim() || `${host.label} · Overlay ${host.overlays}`;
      if (url !== undefined) shots.push({ label, url });
      continue;
    }
    ordinal += 1;
    const label = page.page_name?.trim() || `Page ${ordinal}`;
    hosts.set(page.page_index, { label, overlays: 0 });
    if (url !== undefined) shots.push({ label, url });
  }
  if (reviewed === undefined && reviewUrl !== undefined) {
    shots.push({ label: `Page ${ordinal + 1}`, url: reviewUrl });
  }
  return shots;
};

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const firstApp = (apps: Record<string, string>): string | undefined =>
  apps.ios ?? Object.values(apps)[0];

type SampleApp = { applicationId: string } | { unreachable: string };

export const returnLinkOf = (app: Application | undefined): ReturnLink | undefined => {
  if (app === undefined) return undefined;
  if (app.team_id && app.bundle_id) return "universal";
  return app.apple_url_scheme ? "scheme" : "none";
};

function sampleApp(
  apps: Record<string, string>,
  surface?: { kind: string; id: string; platforms?: readonly string[] },
  platform?: string,
): SampleApp {
  const declared = [...new Set(surface?.platforms ?? [])];
  if (surface === undefined || declared.length === 0) {
    const applicationId = firstApp(apps);
    return applicationId === undefined
      ? {
          unreachable:
            "This project is not bound to an app yet — run `superwall push` once to pick one.",
        }
      : { applicationId };
  }
  const device = platform?.toLowerCase();
  const chosen =
    declared.find((entry) => entry === device) ??
    declared.find((entry) => entry === "ios") ??
    declared[0];
  const applicationId = chosen === undefined ? undefined : apps[chosen];
  return applicationId === undefined
    ? {
        unreachable:
          `${surface.kind} \`${surface.id}\` targets \`${chosen}\`, which superwall.lock does not bind to an app yet — ` +
          "run `superwall push` once to bind one.",
      }
    : { applicationId };
}

export function selectServedVersion(dir: string): string {
  const served = frameworkVersion(dir);
  return served === "unknown" ? VERSION : served;
}

export function createStudioActions(
  framework: Framework,
  project: FrameworkProject,
  dir: string = project.root,
): StudioActions {
  let api: SuperwallApi | undefined;
  const ensureApi = async () => (api ??= await requireApi(false));

  const readPreviewImages = async (
    surface: FrameworkSurface,
  ): Promise<PreviewImages | undefined> => {
    const lock = readLock(project.superwallDir);
    const bindings = (surface.kind === "paywall" ? lock.paywalls : lock.funnels)[surface.id];
    const bound = bindings === undefined ? undefined : Object.values(bindings)[0];
    if (!bound) return undefined;
    const client = await ensureApi();
    const session = await client
      .get<PreviewImages>(`/v2/paywalls/${encodeURIComponent(bound.paywallId)}/preview-images`)
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 400) return undefined;
        throw error;
      });
    return session?.status === "ready" ? session : undefined;
  };

  const targetsFor = async (client: SuperwallApi, surface: FrameworkSurface) => {
    const declared = (await collectProjectDeclarations(framework, project.root)).platforms;
    const apps = await resolveApps({
      api: client,
      superwallDir: project.superwallDir,
      wanted: wantedPlatforms([surface], declared),
    });
    return planTargets({ surfaces: [surface], declared, apps });
  };

  return {
    async appScheme() {
      const applicationId = firstApp(readLock(project.superwallDir).apps);
      const roots = schemeSearchRoots(project);
      const [resolved, transport] = await Promise.all([
        appScheme(roots, async () => {
          if (applicationId === undefined) return undefined;
          const client = await ensureApi();
          const applications = await listApplications(client);
          return applications.find((app) => String(app.id) === applicationId)?.apple_url_scheme;
        }),
        detectAppTransportSecurity(roots),
      ]);
      return transport === undefined || transport.allowed
        ? resolved
        : { ...resolved, blocksLocalNetworking: transport.plist };
    },

    async samples(surface, platform) {
      try {
        const platforms =
          surface === undefined
            ? undefined
            : (await collectProjectDeclarations(framework, project.root)).platforms[
                surfaceKey(surface)
              ];
        const picked = sampleApp(
          readLock(project.superwallDir).apps,
          surface && { ...surface, platforms },
          platform,
        );
        if ("unreachable" in picked) return { unreachable: picked.unreachable };
        const { applicationId } = picked;
        const client = await ensureApi();
        const query = `?application_id=${encodeURIComponent(applicationId)}`;
        let unreachable: string | undefined;
        const iosApp = readLock(project.superwallDir).apps.ios;
        const [device, user, catalogue, applications, paymentDomains] = await Promise.all([
          client.get<Sample>(`/v2/users/device-properties-sample${query}`).catch(() => undefined),
          client.get<Sample>(`/v2/users/properties-sample${query}`).catch(() => undefined),
          projectForApplication(client, applicationId)
            .then((projectId) => (projectId ? listProjectCatalogue(client, projectId) : undefined))
            .catch((error: unknown) => {
              unreachable = reason(error);
              return undefined;
            }),
          listApplications(client).catch(() => undefined),
          readPaymentDomains(client, applicationId),
        ]);
        const sampled = applications?.find((app) => String(app.id) === applicationId);
        const appName = sampled?.name;
        const appIcon = sampled?.application_icon ?? undefined;
        const returnLink =
          iosApp === undefined
            ? undefined
            : returnLinkOf(applications?.find((app) => String(app.id) === iosApp));
        return {
          device: device?.properties,
          user: user?.properties,
          products: catalogue?.variables,
          catalog: catalogue && productListings(catalogue),
          ...(appName ? { appName } : {}),
          ...(appIcon ? { appIcon } : {}),
          ...(returnLink ? { returnLink } : {}),
          paymentDomains,
          live: { device: device?.live === true, user: user?.live === true },
          unreachable,
        };
      } catch (error) {
        return { unreachable: reason(error) };
      }
    },

    async run(action, surface, onProgress = () => {}, options = {}) {
      const step = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
        onProgress(name, "start");
        const value = await work();
        onProgress(name, "done");
        return value;
      };

      try {
        const client = await ensureApi();
        const targets = await step("link", () => targetsFor(client, surface));
        const app = (target: SurfaceTarget) => ({
          platform: target.platform,
          applicationId: target.applicationId,
        });

        if (action === "promote") {
          const requested = options.version;
          if (requested !== undefined && targets.length > 1) {
            throw new Error(
              `v${requested} targets one paywall — \`${surface.id}\` is pushed to ${targets
                .map((target) => target.platform)
                .join(
                  ", ",
                )}; run \`superwall promote --id ${surface.id} --platform <platform> --version ${requested}\` instead.`,
            );
          }
          let version = 0;
          for (const target of targets) {
            const binding = await resolveBinding({
              api: client,
              superwallDir: project.superwallDir,
              surface,
              app: app(target),
              surfaces: project.surfaces,
              create: false,
            });
            const promoted = await step("promote", () =>
              promotePaywallVersion(client, binding.paywallId, { version: requested }),
            );
            version = promoted.version;
          }
          return { ok: true, version, live: true };
        }

        const collected = await collectSourceFiles(project.superwallDir);
        const installed = frameworkVersion(project.root);
        let version = 0;
        const external = new Set<string>();
        for (const target of targets) {
          const catalogue = await listApplicationCatalogue(client, target.applicationId);
          const built = await step("build", () =>
            framework.buildSnapshot(project, surface, {
              assetBaseUrl: assetBaseUrl(target.applicationId),
              platform: target.platform,
              catalogue: catalogue.variables,
              stores: catalogue.stores,
            }),
          );
          const binding = await resolveBinding({
            api: client,
            superwallDir: project.superwallDir,
            surface,
            app: app(target),
            name: built.name,
            surfaces: project.surfaces,
          });
          const assets = requireAssets(built);
          const synced = await step("assets", () =>
            syncAssets({ api: client, paywallId: binding.paywallId, assets }),
          );
          const pushed = await step("push", () =>
            pushPaywallVersion(client, binding.paywallId, {
              html: built.html,
              surface: surface.id,
              assets: synced.assets,
              products: versionProducts(
                built.products,
                target.platform,
                catalogue.stores,
                built.billingPlans,
              ),
              settings: built.settings,
              frameworkVersion: installed,
            }),
          );
          await step("source", async () => {
            if (!collected.ok) throw new Error(collected.reason);
            return pushSource({
              api: client,
              superwallDir: project.superwallDir,
              paywallId: binding.paywallId,
              applicationId: binding.applicationId,
              version: pushed.version,
              files: collected.files,
              framework: installed,
              surface: surface.id,
              kind: surface.kind,
              snapshotId: built.snapshotId,
              cli: VERSION,
              external: [...(built.externalSources ?? [])].sort(),
            });
          });
          for (const source of built.externalSources ?? []) external.add(source);
          if (action === "publish") {
            await step("promote", () =>
              promotePaywallVersion(client, binding.paywallId, { version: pushed.version }),
            );
          }
          version = pushed.version;
        }
        warnNotPortable(external);
        return { ok: true, version, live: action === "publish" };
      } catch (error) {
        return { ok: false, error: reason(error) };
      }
    },

    async screenshots(surface: FrameworkSurface) {
      const session = await readPreviewImages(surface);
      if (session === undefined) return undefined;
      const shots = resolveScreenshots(session);
      return shots.length === 0 ? undefined : shots;
    },

    async screenshot(surface: FrameworkSurface) {
      const session = await readPreviewImages(surface);
      return session?.apple_review_image?.url ?? session?.pages?.[0]?.url;
    },

    async status(surface: FrameworkSurface) {
      try {
        const lock = readLock(project.superwallDir);
        const bindings = (surface.kind === "paywall" ? lock.paywalls : lock.funnels)[surface.id];
        const bound = bindings === undefined ? undefined : Object.values(bindings)[0];
        if (!bound) return {};
        const client = await ensureApi();
        const id = encodeURIComponent(bound.paywallId);
        const paywall = await client.get<{
          paywall_url?: string | null;
          version?: number;
          status?: string;
          updated_at?: string;
          identifier?: string;
        }>(`/v2/paywalls/${id}`);
        const live =
          typeof paywall.paywall_url === "string" && typeof paywall.version === "number"
            ? [{ version: paywall.version, url: paywall.paywall_url, live: true }]
            : [];
        const listed = await client
          .get<{
            data?: { version: number; url: string; live?: boolean; created_at?: string }[];
          }>(`/v2/paywalls/${id}/versions`)
          .then(
            (response) => ({
              versions: (response.data ?? []).map((entry) => ({
                version: entry.version,
                url: entry.url,
                live: entry.live === true,
                pushedAt: entry.created_at,
              })),
            }),
            (error: unknown) => ({ versions: live, unreachable: reason(error) }),
          );
        return {
          paywallId: bound.paywallId,
          ...listed,
          active: paywall.status === "active",
          updatedAt: paywall.updated_at,
          identifier: paywall.identifier,
        };
      } catch (error) {
        return { unreachable: reason(error) };
      }
    },

    update() {
      return resolveUpdate(dir, selectServedVersion(project.root));
    },
  };
}
