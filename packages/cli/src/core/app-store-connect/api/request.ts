import type { CommandContext } from "@/program/command";
import { pickOrganization, pickScope } from "@/core/account/scope";
import { findIntegrations } from "@/core/api/integrations";
import type { SuperwallApi } from "@/core/api/client";
import { parseParams } from "@/core/api/params";
import { apiCall } from "@/ui/spinner";
import { printAscPlan } from "@/core/app-store-connect/resources/print";
import type { PlannedRequest } from "@/core/app-store-connect/resources/session";
import { ascProxy, listAscConfigs } from "./client";
import { withAppleErrors } from "./errors";
import { formatReplacement, selectReplacement } from "./replaced";
import { buildAscBody, lookupAscOp, validateAscBody } from "./schema";
import {
  type AscIndex,
  downloadAscIndex,
  findCachedIndex,
  indexIsStale,
  refreshInBackground,
  writeCachedIndex,
} from "./spec";

type AscVerb = "get" | "post" | "patch" | "delete";

export async function ensureAscIndex(ctx: CommandContext): Promise<void> {
  const cached: AscIndex | undefined = findCachedIndex();
  if (!cached) {
    const index = await apiCall(ctx, "Fetching App Store Connect schema", () => downloadAscIndex());
    writeCachedIndex(index);
    return;
  }
  if (indexIsStale(cached)) refreshInBackground();
}

export async function resolveAscOrgApi(ctx: CommandContext<"required">): Promise<SuperwallApi> {
  return ctx.api.forOrg(await pickOrganization(ctx, ctx.api));
}

export async function resolveAscTeam(ctx: CommandContext, api: SuperwallApi, team: string | undefined): Promise<string> {
  if (team) return team;
  const configs = await apiCall(ctx, "Finding App Store Connect", () => listAscConfigs(api));
  const [first] = configs;
  if (!first) throw await resolveNotConnected(ctx, api);
  if (configs.length > 1) {
    const teams = configs.map((c) => String(c.team_id ?? c.id ?? "")).join(", ");
    throw new Error(`Multiple App Store Connect teams (${teams}). Pass --team <id>.`);
  }
  return String(first.team_id ?? first.id ?? "");
}

async function resolveNotConnected(ctx: CommandContext, api: SuperwallApi): Promise<Error> {
  if (!ctx.target.app) {
    return new Error("App Store Connect isn't connected. Run `superwall asc keys promote --app <app>` to use an app's saved key, or `superwall asc keys create --help`.");
  }
  const scope = await pickScope(ctx, api, true);
  const appId = scope.applicationId ?? ctx.target.app;
  const name = scope.appName ?? appId;
  const saved = await apiCall(ctx, "Loading the app's keys", () => findIntegrations(api, appId));
  const key = saved.app_store_connect_configuration;
  if (key && !key.has_private_key) {
    return new Error(
      `App Store Connect isn't connected for this organization, and the API key ${key.key_id} saved on \`${name}\` has no private key, so it can't sign. Save its .p8 with \`superwall asc keys update api_key --app ${appId} --key-id ${key.key_id} --issuer ${key.issuer_id} --key-file <path.p8>\`, then run \`superwall asc keys promote --app ${appId}\`.`,
    );
  }
  if (key) {
    return new Error(
      `App Store Connect isn't connected for this organization. The asc commands sign with the organization's key, not the one saved on an app: run \`superwall asc keys promote --app ${appId}\` to give the organization the API key ${key.key_id} saved on \`${name}\`.`,
    );
  }
  return new Error(
    `App Store Connect isn't connected, and \`${name}\` has no API key saved. Run \`superwall asc keys create api_key --app ${appId} --help\`.`,
  );
}

export async function sendAscRequest(
  ctx: CommandContext<"required">,
  verb: AscVerb,
  path: string,
  options: { data: string[]; team?: string; force: boolean },
): Promise<unknown> {
  const api = await resolveAscOrgApi(ctx);
  const body = await buildAscRequestBody(ctx, verb, path, options);
  const teamId = await resolveAscTeam(ctx, api, options.team);
  const response = await apiCall(ctx, `${verb.toUpperCase()} ${path}`, () => withAppleErrors(() => ascProxy(api, teamId, verb, path, Object.keys(body).length ? body : undefined)));
  return response ?? { ok: true };
}

export async function runAscWrite(
  ctx: CommandContext<"required">,
  verb: Exclude<AscVerb, "get">,
  path: string,
  options: { data: string[]; team?: string; force: boolean; dryRun: boolean },
): Promise<void> {
  if (!options.dryRun) return ctx.output.data(await sendAscRequest(ctx, verb, path, options));
  const body = await buildAscRequestBody(ctx, verb, path, options);
  const planned: PlannedRequest = { method: verb.toUpperCase(), path };
  if (Object.keys(body).length) planned.body = body;
  printAscPlan(ctx, [planned]);
}

async function buildAscRequestBody(
  ctx: CommandContext,
  verb: AscVerb,
  path: string,
  options: { data: string[]; force: boolean },
): Promise<Record<string, unknown>> {
  if (!path.startsWith("/")) throw new Error(`Path must start with "/", e.g. /v1/apps`);
  const replaced = selectReplacement(verb, path);
  if (replaced) ctx.ui.warn(formatReplacement(replaced));
  let body = parseParams(options.data);
  if (verb === "get") return body;
  if (verb === "delete" && !options.data.length && !path.includes("/relationships/")) return body;

  await ensureAscIndex(ctx);
  const found = lookupAscOp(verb, path);
  if (!found) return body;
  if (found.op.linkage) body = gatherRepeated(options.data, body, ["id", path.split("/").filter(Boolean).at(-1) ?? "id"]);
  body = buildAscBody(found.op, verb, path, body);
  const problems = validateAscBody(found.op, verb, body);
  if (problems.length && !options.force)
    throw new Error(
      `Invalid ${verb.toUpperCase()} ${path} body:\n` +
        problems.map((p) => `  • ${p}`).join("\n") +
        `\nFix and retry, run \`superwall asc docs ${path} ${verb}\`, or pass --force to send as-is.`,
    );
  return body;
}

function gatherRepeated(pairs: string[], body: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const values = new Map<string, unknown[]>();
  for (const pair of pairs)
    for (const [key, value] of Object.entries(parseParams([pair])))
      if (keys.includes(key)) values.set(key, [...(values.get(key) ?? []), value]);
  const out = { ...body };
  for (const [key, list] of values) if (list.length > 1) out[key] = list;
  return out;
}
