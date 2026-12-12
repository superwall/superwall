import * as fs from "node:fs";
import * as path from "node:path";
import type { SuperwallApi } from "@/core/api/client";
import { listResource, titleCase, type Row } from "@/core/api/resources";
import type { CampaignDefinitionShape, ProductDefinitionShape } from "@/core/paywalls/project/framework";
import {
  readTarget,
  writeCampaignState,
  writeProductState,
  type CampaignBinding,
  type LockFile,
} from "@/core/paywalls/project/lock";

export type ImportKind = "campaign" | "product";

export interface Imported {
  kind: ImportKind;
  id: string;
  file: string;
  platforms?: string[];
}

export interface Skipped {
  kind: ImportKind;
  id: string;
  reason: string;
}

export interface ImportReport {
  imported: Imported[];
  skipped: Skipped[];
}

export class ImportError extends Error {}

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);

const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

const idOf = (value: unknown): string | undefined => {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number") return String(value);
  return undefined;
};

export function slugOf(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? fallback : slug;
}

function uniqueSlug(wanted: string, taken: ReadonlySet<string>): string {
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; ; n++) {
    const candidate = `${wanted}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function literal(value: unknown, depth = 0): string {
  const pad = "  ".repeat(depth + 1);
  const close = "  ".repeat(depth);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[\n${value.map((item) => `${pad}${literal(item, depth + 1)},`).join("\n")}\n${close}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0) return "{}";
    return `{\n${entries
      .map(([key, item]) => `${pad}${IDENTIFIER.test(key) ? key : JSON.stringify(key)}: ${literal(item, depth + 1)},`)
      .join("\n")}\n${close}}`;
  }
  return JSON.stringify(value);
}

export const campaignSource = (definition: CampaignDefinitionShape): string =>
  `import { defineCampaign } from "superwall/config";\n\nexport default defineCampaign(${literal(definition)});\n`;

export const productSource = (definition: ProductDefinitionShape): string =>
  `import { defineProduct } from "superwall/config";\n\nexport default defineProduct(${literal(definition)});\n`;

type Audience = CampaignDefinitionShape["audiences"][number];
type Variant = Audience["variants"][number];

interface CampaignConversion {
  definition?: CampaignDefinitionShape;
  audiences: Record<string, string>;
  reason?: string;
}

const paywallIdOf = (value: unknown): string | undefined => {
  if (value !== null && typeof value === "object") return idOf((value as { id?: unknown }).id);
  return idOf(value);
};

function surfaceOf(target: LockFile, platform: string, paywallId: string): string | undefined {
  for (const section of [target.paywalls, target.funnels]) {
    for (const [surface, bindings] of Object.entries(section)) {
      if (bindings[platform]?.paywallId === paywallId) return surface;
    }
  }
  return undefined;
}

export function convertCampaign(live: Row, target: LockFile, platform: string): CampaignConversion {
  const none: CampaignConversion = { audiences: {} };
  const description = textOf(live.description);
  const placements = rows(live.placements).flatMap((placement): CampaignDefinitionShape["placements"] => {
    const event = textOf(placement.event_name);
    if (event === undefined) return [];
    return placement.enabled === false ? [{ event, enabled: false }] : [event];
  });
  const taken = new Set<string>();
  const audiences: Audience[] = [];
  const ids: Record<string, string> = {};
  for (const [index, audience] of rows(live.audiences).entries()) {
    const remoteId = idOf(audience.id);
    if (remoteId === undefined) return { ...none, reason: "an audience came back with no id" };
    const label = textOf(audience.description);
    const localId = uniqueSlug(slugOf(label ?? "", `audience-${index + 1}`), taken);
    taken.add(localId);

    const rule = audience.rule_conditions;
    const hasRule = rule !== null && typeof rule === "object";
    if (!hasRule && (textOf(audience.expression) ?? textOf(audience.expression_cel)) !== undefined) {
      return { ...none, reason: `audience "${label ?? localId}" is targeted by a rule written outside rule_conditions, which a file cannot hold` };
    }
    const limit = audience.frequency_limit as { occurrences?: unknown; interval?: { type?: unknown } } | null | undefined;
    if (limit !== null && limit !== undefined && (limit.interval?.type !== "infinity" || typeof limit.occurrences !== "number")) {
      return { ...none, reason: `audience "${label ?? localId}" has a frequency limit over a time window, which a file cannot hold` };
    }

    const variants: Variant[] = [];
    for (const variant of rows(audience.variants)) {
      const percentage = variant.percentage;
      if (typeof percentage !== "number") return { ...none, reason: `a variant of audience "${label ?? localId}" has no percentage` };
      if (variant.type === "holdout") {
        variants.push({ holdout: true, percentage });
        continue;
      }
      const paywallId = paywallIdOf(variant.paywall);
      const surface = paywallId === undefined ? undefined : surfaceOf(target, platform, paywallId);
      if (surface === undefined) {
        return {
          ...none,
          reason: `audience "${label ?? localId}" shows paywall ${paywallId ?? "(none)"}, which no paywall or funnel in superwall.lock is bound to on ${platform} — push or pull it first`,
        };
      }
      variants.push({ paywall: surface, percentage });
    }
    ids[localId] = remoteId;
    audiences.push({
      id: localId,
      ...(label !== undefined && label !== titleCase(localId)
        ? { name: label }
        : label === undefined && typeof audience.description === "string"
          ? { name: "" }
          : {}),
      ...(audience.enabled === false ? { enabled: false } : {}),
      ...(hasRule ? { rule } : {}),
      ...(audience.variant_optimization === "ucb1_bandit" ? { optimization: "ucb1_bandit" as const } : {}),
      ...(limit ? { frequencyLimit: limit.occurrences as number } : {}),
      variants,
    });
  }
  if (placements.length === 0) return { ...none, reason: "it has no placement, and a campaign file needs at least one" };
  const notes = textOf(live.notes);
  return {
    audiences: ids,
    definition: {
      ...(description === undefined ? {} : { name: description }),
      ...(notes === undefined ? {} : { notes }),
      placements,
      audiences,
    },
  };
}

const STORES = new Set(["app_store", "play_store", "stripe", "custom"]);
const PERIODS = new Set(["day", "week", "month", "year"]);

export function convertProduct(
  live: Row,
  entitlementName: (value: unknown) => string | undefined,
): { definition?: ProductDefinitionShape; reason?: string } {
  const identifier = textOf(live.identifier);
  if (identifier === undefined) return { reason: "it has no identifier" };
  const store = typeof live.store === "string" ? live.store.toLowerCase() : "";
  if (!STORES.has(store)) return { reason: `its store "${String(live.store)}" is not one a file can name` };
  const entitlements: string[] = [];
  for (const entry of Array.isArray(live.entitlements) ? live.entitlements : []) {
    const name = entitlementName(entry);
    if (name === undefined) return { reason: "one of its entitlements could not be named" };
    entitlements.push(name);
  }
  const price = live.price as { amount?: unknown; currency?: unknown } | null | undefined;
  const subscription = live.subscription as
    | { period?: unknown; period_count?: unknown; trial_period_days?: unknown }
    | null
    | undefined;
  const period = typeof subscription?.period === "string" ? subscription.period.toLowerCase() : undefined;
  if (subscription && (period === undefined || !PERIODS.has(period))) {
    return { reason: `its billing period "${String(subscription.period)}" is not one a file can name` };
  }
  const name = textOf(live.name);
  return {
    definition: {
      identifier,
      store: store as ProductDefinitionShape["store"],
      ...(name === undefined || name === identifier ? {} : { name }),
      ...(price && typeof price.amount === "number" && typeof price.currency === "string"
        ? { price: { amount: price.amount, currency: price.currency } }
        : {}),
      ...(subscription
        ? {
            subscription: {
              period: period as "day" | "week" | "month" | "year",
              ...(typeof subscription.period_count === "number" && subscription.period_count !== 1
                ? { periodCount: subscription.period_count }
                : {}),
              ...(typeof subscription.trial_period_days === "number" && subscription.trial_period_days > 0
                ? { trialDays: subscription.trial_period_days }
                : {}),
            },
          }
        : {}),
      entitlements,
    },
  };
}

export interface ImportInput {
  superwallDir: string;
  sandbox: string | undefined;
  projectId: string;
  kind?: ImportKind;
  id?: string;
}

const writeNew = (file: string, source: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source, { flag: "wx" });
};

async function importProducts(api: SuperwallApi, input: ImportInput, report: ImportReport): Promise<void> {
  const target = readTarget(input.superwallDir, input.sandbox);
  const entitlements = new Map<string, string>();
  for (const row of await listResource(api, "entitlements", { projectId: input.projectId })) {
    const id = idOf(row.id);
    const identifier = textOf(row.identifier);
    if (id !== undefined && identifier !== undefined) entitlements.set(id, identifier);
  }
  const entitlementName = (entry: unknown): string | undefined => {
    if (entry !== null && typeof entry === "object") {
      const row = entry as Row;
      return textOf(row.identifier) ?? (idOf(row.id) === undefined ? undefined : entitlements.get(idOf(row.id) as string));
    }
    const id = idOf(entry);
    return id === undefined ? undefined : entitlements.get(id);
  };

  const owned = new Map(Object.entries(target.products ?? {}).map(([name, state]) => [state.id, name]));
  const taken = new Set(Object.keys(target.products ?? {}));
  const dir = path.join(input.superwallDir, "products");
  for (const live of await listResource(api, "products", { projectId: input.projectId })) {
    const remoteId = idOf(live.id);
    const identifier = textOf(live.identifier) ?? remoteId ?? "unknown";
    const wanted = slugOf(identifier, `product-${remoteId ?? "x"}`);
    if (input.id !== undefined && ![remoteId, identifier, wanted].includes(input.id)) continue;
    if (remoteId === undefined) {
      report.skipped.push({ kind: "product", id: identifier, reason: "Superwall sent it with no id" });
      continue;
    }
    const managed = owned.get(remoteId);
    if (managed !== undefined) {
      report.skipped.push({ kind: "product", id: identifier, reason: `already managed as products/${managed}.ts` });
      continue;
    }
    const converted = convertProduct(live, entitlementName);
    if (converted.definition === undefined) {
      report.skipped.push({ kind: "product", id: identifier, reason: converted.reason ?? "it could not be read" });
      continue;
    }
    const name = uniqueSlug(wanted, taken);
    const file = path.join(dir, `${name}.ts`);
    if (fs.existsSync(file)) {
      report.skipped.push({ kind: "product", id: identifier, reason: `products/${name}.ts already exists and is not in superwall.lock — adopt or remove it first` });
      continue;
    }
    writeNew(file, productSource(converted.definition));
    writeProductState(input.superwallDir, name, { id: remoteId }, input.sandbox);
    taken.add(name);
    report.imported.push({ kind: "product", id: name, file: `products/${name}.ts` });
  }
}

async function importCampaigns(api: SuperwallApi, input: ImportInput, report: ImportReport): Promise<void> {
  const target = readTarget(input.superwallDir, input.sandbox);
  const owned = new Map<string, string>();
  for (const [campaign, byPlatform] of Object.entries(target.campaigns ?? {})) {
    for (const binding of Object.values(byPlatform)) owned.set(binding.id, campaign);
  }
  const taken = new Set(Object.keys(target.campaigns ?? {}));
  const fresh = new Map<string, { id: string; source: string; platforms: Set<string>; definition: CampaignDefinitionShape }>();
  const dir = path.join(input.superwallDir, "campaigns");

  for (const [platform, applicationId] of Object.entries(target.apps)) {
    for (const row of await listResource(api, "campaigns", { projectId: input.projectId, applicationId })) {
      const remoteId = idOf(row.id);
      const label = textOf(row.description) ?? remoteId ?? "unknown";
      const wanted = slugOf(label, `campaign-${remoteId ?? "x"}`);
      if (input.id !== undefined && ![remoteId, wanted].includes(input.id)) continue;
      if (remoteId === undefined) {
        report.skipped.push({ kind: "campaign", id: label, reason: "Superwall sent it with no id" });
        continue;
      }
      const managed = owned.get(remoteId);
      if (managed !== undefined) {
        report.skipped.push({ kind: "campaign", id: label, reason: `already managed as campaigns/${managed}/campaign.ts` });
        continue;
      }
      if (row.archived === true) {
        report.skipped.push({ kind: "campaign", id: label, reason: "it is archived" });
        continue;
      }
      const live = await api.get<Row>(`/v2/campaigns/${encodeURIComponent(remoteId)}`);
      const converted = convertCampaign(live, target, platform);
      if (converted.definition === undefined) {
        report.skipped.push({ kind: "campaign", id: label, reason: converted.reason ?? "it could not be read" });
        continue;
      }
      const source = campaignSource(converted.definition);
      const binding: CampaignBinding = { id: remoteId, audiences: converted.audiences };

      const same = [...fresh.values()].find((entry) => entry.source === source && !entry.platforms.has(platform));
      if (same !== undefined) {
        writeCampaignState(input.superwallDir, same.id, platform, binding, input.sandbox);
        same.platforms.add(platform);
        fs.writeFileSync(path.join(dir, same.id, "campaign.ts"), campaignSource({ ...same.definition, platforms: [...same.platforms] as NonNullable<CampaignDefinitionShape["platforms"]> }));
        const done = report.imported.find((entry) => entry.kind === "campaign" && entry.id === same.id);
        done?.platforms?.push(platform);
        continue;
      }
      const id = uniqueSlug(wanted, taken);
      const file = path.join(dir, id, "campaign.ts");
      if (fs.existsSync(file)) {
        report.skipped.push({ kind: "campaign", id: label, reason: `campaigns/${id}/campaign.ts already exists and is not in superwall.lock — adopt or remove it first` });
        continue;
      }
      writeNew(file, campaignSource({ ...converted.definition, platforms: [platform] as NonNullable<CampaignDefinitionShape["platforms"]> }));
      writeCampaignState(input.superwallDir, id, platform, binding, input.sandbox);
      taken.add(id);
      fresh.set(id, { id, source, platforms: new Set([platform]), definition: converted.definition });
      report.imported.push({ kind: "campaign", id, file: `campaigns/${id}/campaign.ts`, platforms: [platform] });
    }
  }
}

export async function importResources(api: SuperwallApi, input: ImportInput): Promise<ImportReport> {
  const report: ImportReport = { imported: [], skipped: [] };
  if (input.kind !== "campaign") await importProducts(api, input, report);
  if (input.kind !== "product") await importCampaigns(api, input, report);
  if (input.id !== undefined && report.imported.length === 0 && report.skipped.length === 0) {
    throw new ImportError(`No ${input.kind ?? "campaign or product"} "${input.id}" in this environment — check the id, or \`superwall import\` to take everything.`);
  }
  return report;
}
