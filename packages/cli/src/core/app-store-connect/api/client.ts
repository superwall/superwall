import type { SuperwallApi } from "@/core/api/client";
import type { Row } from "@/core/api/resources";

interface AscCredentials {
  keyId: string;
  issuerId: string;
  privateKey: string;
  accountName?: string;
  teamId?: string;
}

function ascBase(api: SuperwallApi): string {
  const orgId = api.org.id;
  if (!orgId) throw new Error("App Store Connect needs the app's account - pass --app <id>.");
  return `/v2/organizations/${orgId}/app-store-connect`;
}

export async function listAscConfigs(api: SuperwallApi): Promise<Row[]> {
  const res = await api.get<{ data?: Row[] }>(ascBase(api));
  return res.data ?? [];
}

export function createAscConfig(api: SuperwallApi, c: AscCredentials): Promise<Row> {
  return api.post<Row>(ascBase(api), {
    key_id: c.keyId,
    issuer_id: c.issuerId,
    private_key: c.privateKey,
    ...(c.teamId ? { team_id: c.teamId } : {}),
    ...(c.accountName ? { account_name: c.accountName } : {}),
  });
}

const keyQuery = (keyId: string | undefined) => (keyId ? `?key_id=${encodeURIComponent(keyId)}` : "");

export function replaceAscConfig(api: SuperwallApi, teamId: string, c: AscCredentials, replacing?: string): Promise<Row> {
  return api.patch<Row>(`${ascBase(api)}/${teamId}${keyQuery(replacing)}`, {
    key_id: c.keyId,
    issuer_id: c.issuerId,
    private_key: c.privateKey,
    validate: true,
    ...(c.accountName ? { account_name: c.accountName } : {}),
  });
}

export type AscKeyPromotionOutcome = "saved" | "exists" | "no_team_id" | "apple_unavailable" | "failed";

export interface AscKeyPromotion {
  object: "app_store_connect_key_promotion";
  application_id: number | string;
  organization_id: number | string;
  key_id: string;
  team_id: string | null;
  outcome: AscKeyPromotionOutcome;
}

export function promoteAppAscKey(api: SuperwallApi, applicationId: string): Promise<AscKeyPromotion> {
  return api.post<AscKeyPromotion>(`${ascBase(api)}/applications/${applicationId}/import`, {});
}

export interface AppRef {
  projectId: string;
  applicationId: string;
}

export interface KeyVerdict {
  valid: boolean;
  error: string | null;
}

function appIntegrations(app: AppRef): string {
  return `/v2/projects/${app.projectId}/applications/${app.applicationId}/integrations`;
}

export function replaceAppAscKey(api: SuperwallApi, app: AppRef, c: AscCredentials): Promise<KeyVerdict> {
  return api.put<KeyVerdict>(`${appIntegrations(app)}/app-store-connect/configuration`, {
    key_id: c.keyId,
    issuer_id: c.issuerId,
    private_key: c.privateKey,
  });
}

export function replaceAppPurchaseKey(
  api: SuperwallApi,
  app: AppRef,
  c: AscCredentials & { bundleId: string; setApplicationBundleId?: boolean },
): Promise<KeyVerdict> {
  return api.put<KeyVerdict>(`${appIntegrations(app)}/in-app-purchase/configuration`, {
    bundle_id: c.bundleId,
    key_id: c.keyId,
    issuer_id: c.issuerId,
    private_key: c.privateKey,
    ...(c.setApplicationBundleId ? { set_application_bundle_id: true } : {}),
  });
}

export async function findAppNotificationUrl(api: SuperwallApi, app: AppRef): Promise<string> {
  const res = await api.get<{ url: string }>(
    `${appIntegrations(app)}/app-store-connect/notification-url`,
  );
  return res.url;
}

export function removeAscConfig(api: SuperwallApi, teamId: string, keyId?: string): Promise<{ success: boolean }> {
  return api.del<{ success: boolean }>(`${ascBase(api)}/${teamId}${keyQuery(keyId)}`);
}

export const ASC_KEY_HEADER = "X-Superwall-Asc-Key-Id";

type ApiOptions = Parameters<SuperwallApi["get"]>[1];

export function withAscKey(api: SuperwallApi, keyId: string): SuperwallApi {
  const keyed = <O extends ApiOptions>(options?: O) => ({ ...options, headers: { ...options?.headers, [ASC_KEY_HEADER]: keyId } });
  return {
    ...api,
    get: <T>(path: string, options?: ApiOptions) => api.get<T>(path, keyed(options)),
    getText: (path: string, options?: ApiOptions) => api.getText(path, keyed(options)),
    post: <T>(path: string, body: unknown, options?: ApiOptions) => api.post<T>(path, body, keyed(options)),
    put: <T>(path: string, body: unknown, options?: ApiOptions) => api.put<T>(path, body, keyed(options)),
    patch: <T>(path: string, body: unknown, options?: ApiOptions) => api.patch<T>(path, body, keyed(options)),
    del: <T>(path: string, options?: Parameters<SuperwallApi["del"]>[1]) => api.del<T>(path, keyed(options)),
  };
}

export function ascProxy<T>(
  api: SuperwallApi,
  teamId: string,
  method: "get" | "post" | "patch" | "delete",
  ascPath: string,
  body?: unknown,
  accept?: string,
): Promise<T> {
  const path = `${ascBase(api)}/proxy/${teamId}${ascPath}`;
  switch (method) {
    case "get":
      return api.get<T>(path, accept ? { headers: { accept } } : undefined);
    case "post":
      return api.post<T>(path, body ?? {});
    case "patch":
      return api.patch<T>(path, body ?? {});
    case "delete":
      return api.del<T>(path, body === undefined ? {} : { body });
  }
}

export function ascProxyText(api: SuperwallApi, teamId: string, ascPath: string, accept: string): Promise<string> {
  return api.getText(`${ascBase(api)}/proxy/${teamId}${ascPath}`, { headers: { accept } });
}

export function ascProxyGet<T>(api: SuperwallApi, teamId: string, ascPath: string): Promise<T> {
  return ascProxy<T>(api, teamId, "get", ascPath);
}
