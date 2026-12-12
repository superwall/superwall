/**
 * A staff request: `--org <id>` on a command sends its API calls to that organization's staff CLI
 * origin, `https://c-<org>.app.superwallstaff.com` (paywall-next `apps/api/src/staff-cli-worker.ts`),
 * with three things and no API key:
 *
 * - `cf-access-token`: the Access token for that host, from `cloudflared`;
 * - `x-superwall-staff-grant`: the org's write grant, from the authority's `POST /cli/grants`
 *   (asked for silently with the sign-in's CLI token, cached in the keychain until it expires);
 * - `DPoP`: a fresh proof with the sign-in's key, which the grant is bound to.
 *
 * Every change shows in the customer's audit log as Superwall staff, and every grant is posted to
 * staff's Slack.
 */
import { accessTokens, type AccessTokens } from "./cloudflared";
import { readStaffCredentials, removeStaffCredentials, writeStaffCredentials, type StaffCredentials } from "./credentials";
import { createDpopProof, type StaffKey } from "./dpop";
import { StaffAccessRefused, StaffSignInRequired, staffCliOrigin, type StaffScope } from "./scope";

export { parseStaffOrg, StaffAccessRefused, StaffSignInRequired, staffCliOrigin, type StaffScope } from "./scope";

/** A grant is renewed this long before it expires, so a request never lands on a dead one. */
const GRANT_RENEW_SECONDS = 60;

/** Codes from `POST /cli/grants` that mean the sign-in itself is over. */
const SIGN_IN_OVER = new Set([
  "cli_token_required",
  "cli_token_invalid",
  "cli_login_expired",
  "cli_login_revoked",
  "cli_session_ended",
  "cli_token_not_yours",
  "device_mismatch",
  "no_active_session",
]);

export interface StaffDeps {
  tokens?: AccessTokens;
  fetch?: typeof fetch;
  now?: () => number;
}

const nowSeconds = (deps: StaffDeps) => Math.floor((deps.now ?? Date.now)() / 1000);

async function askGrant(
  credentials: StaffCredentials,
  key: StaffKey,
  scope: StaffScope,
  deps: StaffDeps,
): Promise<{ token: string; expiresAt: number }> {
  const url = `${credentials.authority}/cli/grants`;
  const tokens = deps.tokens ?? accessTokens();
  const response = await (deps.fetch ?? fetch)(url, {
    method: "POST",
    redirect: "manual",
    headers: {
      // Every write to the authority carries its own origin; a browser on another site can't.
      origin: credentials.authority,
      "content-type": "application/json",
      accept: "application/json",
      "cf-access-token": await tokens.token(credentials.authority),
      authorization: `DPoP ${credentials.cliToken}`,
      dpop: await createDpopProof({ key, token: credentials.cliToken, method: "POST", url, nowSeconds: nowSeconds(deps) }),
    },
    body: JSON.stringify({ org: Number(scope.org), reason: scope.reason.slice(0, 200) }),
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`Cloudflare Access sent the request to sign in. Run \`cloudflared access login ${credentials.authority}\`, then try again.`);
  }
  const body = (await response.json().catch(() => ({}))) as { grant?: unknown; expiresAt?: unknown; error?: unknown; detail?: unknown };
  if (response.ok && typeof body.grant === "string" && typeof body.expiresAt === "number") {
    return { token: body.grant, expiresAt: body.expiresAt };
  }
  const code = typeof body.error === "string" ? body.error : `http_${response.status}`;
  if (SIGN_IN_OVER.has(code)) {
    await removeStaffCredentials();
    throw new StaffSignInRequired("Your staff sign-in has ended");
  }
  throw new StaffAccessRefused(code, typeof body.detail === "string" ? body.detail : undefined);
}

/** The org's live grant: the cached one, or a new one from the authority. */
export async function staffGrant(scope: StaffScope, deps: StaffDeps = {}): Promise<{ token: string; key: StaffKey }> {
  const signedIn = await readStaffCredentials((deps.now ?? Date.now)());
  if (!signedIn) throw new StaffSignInRequired();
  const { credentials, key } = signedIn;
  const now = nowSeconds(deps);
  const cached = credentials.grants[scope.org];
  if (cached && cached.expiresAt - GRANT_RENEW_SECONDS > now) return { token: cached.token, key };
  const fresh = await askGrant(credentials, key, scope, deps);
  const grants = Object.fromEntries(Object.entries(credentials.grants).filter(([, grant]) => grant.expiresAt > now));
  await writeStaffCredentials({ ...credentials, grants: { ...grants, [scope.org]: fresh } });
  return { token: fresh.token, key };
}

/**
 * The CLI lists projects with `GET /v2/projects`; a staff grant never adds the organization to a
 * staffer's own listing, so that one request names it (`organization_id`).
 */
export function staffPath(scope: StaffScope, path: string): string {
  const url = new URL(path, "http://staff.invalid");
  if (url.pathname === "/v2/projects" && !url.searchParams.has("organization_id")) {
    url.searchParams.set("organization_id", scope.org);
  }
  return `${url.pathname}${url.search}`;
}

/** Sends one API request to the org's staff CLI origin. */
export async function staffFetch(
  scope: StaffScope,
  path: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
  deps: StaffDeps = {},
): Promise<Response> {
  const origin = staffCliOrigin(scope.org);
  const url = `${origin}${staffPath(scope, path)}`;
  const { token, key } = await staffGrant(scope, deps);
  const tokens = deps.tokens ?? accessTokens();
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(init.headers)) {
    if (name.toLowerCase() !== "authorization") headers[name] = value;
  }
  const response = await (deps.fetch ?? fetch)(url, {
    method: init.method,
    redirect: "manual",
    ...(init.signal ? { signal: init.signal } : {}),
    headers: {
      ...headers,
      "cf-access-token": await tokens.token(origin),
      "x-superwall-staff-grant": token,
      dpop: await createDpopProof({ key, token, method: init.method, url, nowSeconds: nowSeconds(deps) }),
    },
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`Cloudflare Access sent the request to sign in. Run \`cloudflared access login ${origin}\`, then try again.`);
  }
  return response;
}
