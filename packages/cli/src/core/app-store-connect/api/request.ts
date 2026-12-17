import type { CommandContext } from "@/program/command";
import { pickOrganization, pickScope } from "@/core/account/scope";
import { findIntegrations } from "@/core/api/integrations";
import type { SuperwallApi } from "@/core/api/client";
import type { Row } from "@/core/api/resources";
import { parseParams } from "@/core/api/params";
import { apiCall } from "@/ui/spinner";
import { printAscPlan } from "@/core/app-store-connect/resources/print";
import type { PlannedRequest } from "@/core/app-store-connect/resources/session";
import { ascProxy, ascProxyText, listAscConfigs, withAscKey } from "./client";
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

export interface AscSigner {
  team?: string | undefined;
  key?: string | undefined;
}

export interface AscTarget {
  api: SuperwallApi;
  teamId: string;
}

export async function resolveAscTarget(ctx: CommandContext<"required">, signer: AscSigner): Promise<AscTarget> {
  const api = await resolveAscOrgApi(ctx);
  const teamId = await resolveAscTeam(ctx, api, signer);
  return { api: signer.key ? withAscKey(api, signer.key) : api, teamId };
}

export async function resolveAscTeam(ctx: CommandContext, api: SuperwallApi, { team, key }: AscSigner): Promise<string> {
  if (team && !key) return team;
  const configs = await apiCall(ctx, "Finding App Store Connect", () => listAscConfigs(api));
  if (!configs[0]) throw await resolveNotConnected(ctx, api);
  if (key) return teamOfKey(configs, key, team);
  const teams = [...new Set(configs.map(teamOf))];
  if (teams.length > 1) throw new Error(`Multiple App Store Connect teams (${teams.join(", ")}). Pass --team <id>.`);
  return teams[0] ?? "";
}

function teamOf(config: Row): string {
  return String(config.team_id ?? config.id ?? "");
}

function teamOfKey(configs: Row[], key: string, team: string | undefined): string {
  const found = configs.find((c) => String(c.key_id ?? "") === key && (!team || teamOf(c) === team));
  if (found) return teamOf(found);
  const keys = configs
    .filter((c) => !team || teamOf(c) === team)
    .map((c) => `${String(c.key_id ?? "?")} (team ${teamOf(c)}${c.is_default ? ", default" : ""})`)
    .join(", ");
  const where = team ? `team ${team}` : "the organization";
  throw new Error(`Key ${key} isn't one of ${where}'s App Store Connect keys${keys ? `: ${keys}` : ""}. Nothing was sent. Run \`superwall asc keys list\`.`);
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
  options: { data: string[]; team?: string | undefined; key?: string | undefined; force: boolean },
): Promise<unknown> {
  const body = await buildAscRequestBody(ctx, verb, path, options);
  const accept = verb === "get" ? await findAscAccept(ctx, path) : undefined;
  const answer = answerKind(accept);
  if (answer === "unreadable")
    throw new Error(`GET ${path} answers ${accept}, and \`asc get\` reads only JSON and text. Nothing was sent.`);
  const { api, teamId } = await resolveAscTarget(ctx, options);
  if (answer === "text" && accept) {
    const text = await apiCall(ctx, `GET ${path}`, () => withAppleErrors(() => ascProxyText(api, teamId, path, accept)));
    return new AscTextAnswer(accept, text);
  }
  const response = await apiCall(ctx, `${verb.toUpperCase()} ${path}`, () =>
    withAppleErrors(() => ascProxy(api, teamId, verb, path, Object.keys(body).length ? body : undefined, accept)),
  );
  return response ?? { ok: true };
}

export class AscTextAnswer {
  constructor(
    readonly content_type: string,
    readonly body: string,
  ) {}
}

function answerKind(accept: string | undefined): "json" | "text" | "unreadable" {
  if (accept === undefined || /[/+]json$/.test(accept)) return "json";
  return accept.startsWith("text/") ? "text" : "unreadable";
}

async function findAscAccept(ctx: CommandContext, path: string): Promise<string | undefined> {
  try {
    await ensureAscIndex(ctx);
  } catch (error) {
    ctx.ui.warn(
      `Couldn't load Apple's App Store Connect schema (${error instanceof Error ? error.message : String(error)}), so this GET asks for application/json. An endpoint that answers only a vendor type, such as perfPowerMetrics, will answer 406.`,
    );
    return undefined;
  }
  return lookupAscOp("get", path)?.op.accept;
}

export async function runAscWrite(
  ctx: CommandContext<"required">,
  verb: Exclude<AscVerb, "get">,
  path: string,
  options: { data: string[]; team?: string | undefined; key?: string | undefined; force: boolean; dryRun: boolean },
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
