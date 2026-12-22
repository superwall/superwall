import type { SuperwallApi } from "@/core/api/client";
import { orgIdOf } from "@/core/api/orgs";
import { listProjects, type Application, type Project } from "@/core/api/resources";

function asaBase(api: SuperwallApi): string {
  const orgId = api.org.id;
  if (!orgId) throw new Error("Apple Search Ads needs the app's account - pass --app <id>.");
  return `/v2/organizations/${orgId}/apple-search-ads`;
}

export function asaUpstreamPath(path: string): string {
  if (!path.startsWith("/")) throw new Error(`Path must start with "/", e.g. /campaigns`);
  if (path.startsWith("/api/") || path === "/v1" || path.startsWith("/v1/") || path.startsWith("/v1?")) return path;
  return `/v1${path}`;
}

interface AsaProxyOptions {
  adAccountId?: string;
}

export async function asaProxy<T>(
  api: SuperwallApi,
  appId: string,
  method: string,
  asaPath: string,
  body?: unknown,
  options: AsaProxyOptions = {},
): Promise<T> {
  const path = `${asaBase(api)}/proxy/${appId}${asaUpstreamPath(asaPath)}`;
  const request = options.adAccountId ? { headers: { "x-ap-context": `adAccountId=${options.adAccountId}` } } : {};
  switch (method.toUpperCase()) {
    case "GET":
      return api.get<T>(path, request);
    case "POST":
      return api.post<T>(path, body ?? {}, request);
    case "PUT":
      return api.put<T>(path, body ?? {}, request);
    case "DELETE":
      return api.del<T>(path, request);
    default:
      throw new Error(`Unsupported method: ${method}`);
  }
}

export interface AsaApp {
  id: string;
  name?: string;
  project?: string;
  organizationId?: string;
  connected: boolean;
  attributionOnly: boolean;
}

type AsaFlags = { id: string | number; apple_search_ads_configured?: unknown; apple_search_ads_api_connected?: unknown };

export const asaApiConnected = (app: AsaFlags): boolean =>
  typeof app.apple_search_ads_api_connected === "boolean"
    ? app.apple_search_ads_api_connected
    : app.apple_search_ads_configured === true;

export const asaAttributionOnly = (app: AsaFlags): boolean =>
  app.apple_search_ads_configured === true && !asaApiConnected(app);

export const toAsaApp = (project: Project, app: Application): AsaApp => {
  const organizationId = orgIdOf(project);
  return {
    id: String(app.id),
    name: app.name,
    project: project.name,
    ...(organizationId ? { organizationId } : {}),
    connected: asaApiConnected(app),
    attributionOnly: asaAttributionOnly(app),
  };
};

export async function listAsaApps(api: SuperwallApi): Promise<AsaApp[]> {
  const projects = await listProjects(api);
  return projects.flatMap((project) => {
    return (project.applications ?? [])
      .filter((app) => (app.platform ?? "ios").toLowerCase() === "ios")
      .map((app) => toAsaApp(project, app));
  });
}

export function pickAsaApp(apps: AsaApp[], flag: string | undefined): AsaApp {
  if (flag) {
    const app = apps.find((a) => a.id === flag || a.name === flag);
    if (!app) throw new Error(`No iOS app ${flag} that this account can open.`);
    return app;
  }
  const connected = apps.filter((a) => a.connected);
  const [only] = connected;
  if (connected.length === 1 && only) return only;
  if (connected.length === 0) {
    const attribution = apps.filter((a) => a.attributionOnly).map((a) => `${a.name ?? a.id} (${a.id})`);
    const why = attribution.length
      ? ` ${attribution.join(", ")} ${attribution.length === 1 ? "has" : "have"} attribution only, without a complete Apple Ads API key; API calls need Advanced mode with the Client ID, Team ID and Key ID saved.`
      : "";
    throw new Error(
      `Apple Search Ads isn't connected on any app.${why} Connect it in the dashboard (app → Integrations → Apple Search Ads → Advanced), or pass --app <id>.`,
    );
  }
  const names = connected.map((a) => `${a.name ?? a.id} (${a.id})`).join(", ");
  throw new Error(`Apple Search Ads is connected on several apps (${names}). Pass --app <id>.`);
}
