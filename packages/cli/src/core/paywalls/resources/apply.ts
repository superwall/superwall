import { createHash } from "node:crypto";
import type {
  CampaignDefinitionShape,
  ProductDefinitionShape,
} from "@/core/paywalls/project/framework";
import { ApiError, type SuperwallApi } from "@/core/api/client";
import {
  createEntitlement,
  createProduct,
  listResource,
  titleCase,
  type Row,
} from "@/core/api/resources";
import {
  readTarget,
  writeCampaignState,
  writeProductState,
  type CampaignBinding,
} from "@/core/paywalls/project/lock";

export interface ProductFile {
  name: string;
  definition: ProductDefinitionShape;
}

export interface CampaignFile {
  id: string;
  definition: CampaignDefinitionShape;
}

export type Say = (line: string) => void;

const digestOf = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

const idOf = (row: Row | undefined): string | undefined =>
  row?.id === undefined ? undefined : String(row.id);

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);

const isNotFound = (error: unknown): boolean => error instanceof ApiError && error.status === 404;

const EMPTY_RULE = { operator: "and", conditions: [] };

export async function ensureEntitlements(
  api: SuperwallApi,
  projectId: string,
  identifiers: readonly string[],
): Promise<Map<string, string>> {
  const known = new Map<string, string>();
  const wanted = [...new Set(identifiers)];
  if (wanted.length === 0) return known;
  for (const row of await listResource(api, "entitlements", { projectId })) {
    if (typeof row.identifier === "string" && row.id !== undefined)
      known.set(row.identifier, String(row.id));
  }
  for (const identifier of wanted) {
    if (known.has(identifier)) continue;
    const created = await createEntitlement(api, { projectId }, identifier);
    const id = idOf(created);
    if (id === undefined)
      throw new Error(`Superwall created entitlement "${identifier}" but sent no id.`);
    known.set(identifier, id);
  }
  return known;
}

const productBody = (definition: ProductDefinitionShape, entitlementIds: string[]) => ({
  ...(definition.store === "stripe" ? {} : { store: definition.store }),
  identifier: definition.identifier,
  name: definition.name ?? definition.identifier,
  ...(definition.price ? { price: definition.price } : {}),
  ...(definition.subscription
    ? {
        subscription: {
          period: definition.subscription.period,
          period_count: definition.subscription.periodCount ?? 1,
          ...(definition.subscription.trialDays === undefined
            ? {}
            : { trial_period_days: definition.subscription.trialDays }),
        },
      }
    : {}),
  entitlements: entitlementIds,
});

export async function pushProducts(
  api: SuperwallApi,
  input: {
    superwallDir: string;
    sandbox: string;
    projectId: string;
    products: readonly ProductFile[];
  },
  say: Say,
): Promise<void> {
  if (input.products.length === 0) return;
  const entitlements = await ensureEntitlements(
    api,
    input.projectId,
    input.products.flatMap((product) => product.definition.entitlements),
  );
  let liveByIdentifier: Map<string, string> | undefined;
  const adoptable = async (identifier: string, store: string): Promise<string | undefined> => {
    if (liveByIdentifier === undefined) {
      liveByIdentifier = new Map();
      for (const row of await listResource(api, "products", { projectId: input.projectId })) {
        const id = idOf(row);
        if (id !== undefined && typeof row.identifier === "string" && row.archived !== true) {
          liveByIdentifier.set(`${String(row.store ?? "").toLowerCase()}|${row.identifier}`, id);
        }
      }
    }
    const found = liveByIdentifier.get(`${store.toLowerCase()}|${identifier}`);
    return found !== undefined && !ownedElsewhere(found) ? found : undefined;
  };
  const ownedElsewhere = (id: string): boolean =>
    Object.values(readTarget(input.superwallDir, input.sandbox).products ?? {}).some(
      (state) => state.id === id,
    );
  for (const { name, definition } of input.products) {
    const ids = definition.entitlements.map((identifier) => entitlements.get(identifier) as string);
    const body = productBody(definition, ids);
    const digest = digestOf(body);
    const state = readTarget(input.superwallDir, input.sandbox).products?.[name];
    if (state?.digest === digest) {
      say(`products/${name} unchanged`);
      continue;
    }
    const knownId = state?.id ?? (await adoptable(definition.identifier, definition.store));
    if (knownId !== undefined) {
      try {
        await api.patch(`/v2/products/${encodeURIComponent(knownId)}`, {
          ...body,
          price: definition.price ?? null,
          subscription: "subscription" in body ? body.subscription : null,
        });
        writeProductState(input.superwallDir, name, { id: knownId, digest }, input.sandbox);
        say(`products/${name} updated`);
        continue;
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    }
    const created = await createProduct(
      api,
      { projectId: input.projectId },
      definition.identifier,
      {
        ...(definition.store === "stripe" ? {} : { store: definition.store }),
        name: body.name,
        ...(definition.price ? { price: definition.price } : {}),
        ...("subscription" in body ? { subscription: body.subscription } : {}),
        entitlements: ids,
      },
    );
    const id = idOf(created);
    if (id === undefined)
      throw new Error(`Superwall created product "${definition.identifier}" but sent no id.`);
    writeProductState(input.superwallDir, name, { id, digest }, input.sandbox);
    say(`products/${name} created`);
  }
}

interface AudienceBody {
  enabled: boolean;
  description: string;
  rule_conditions?: unknown;
  variant_optimization: "none" | "ucb1_bandit";
  variants: { type: "treatment" | "holdout"; paywall: string | null; percentage: number }[];
}

type PaywallOf = (surfaceId: string) => string | undefined;

export function missingPaywalls(
  definition: CampaignDefinitionShape,
  paywallOf: PaywallOf,
): string[] {
  const missing = new Set<string>();
  for (const audience of definition.audiences) {
    for (const variant of audience.variants) {
      if ("paywall" in variant && paywallOf(variant.paywall) === undefined)
        missing.add(variant.paywall);
    }
  }
  return [...missing];
}

const audienceBody = (
  audience: CampaignDefinitionShape["audiences"][number],
  id: string,
  paywallOf: PaywallOf,
  explicitRule: boolean,
): AudienceBody => ({
  enabled: audience.enabled ?? true,
  description: audience.name ?? titleCase(id),
  ...(audience.rule !== undefined
    ? { rule_conditions: audience.rule }
    : explicitRule
      ? { rule_conditions: EMPTY_RULE }
      : {}),
  variant_optimization: audience.optimization ?? "none",
  variants: audience.variants.map((variant) =>
    "paywall" in variant
      ? {
          type: "treatment",
          paywall: paywallOf(variant.paywall) as string,
          percentage: variant.percentage,
        }
      : { type: "holdout", paywall: null, percentage: variant.percentage },
  ),
});

const frequencyBody = (limit: number | undefined) =>
  limit === undefined ? null : { occurrences: limit, interval: { type: "infinity" } };

const placementsOf = (definition: CampaignDefinitionShape) =>
  definition.placements.map((placement) =>
    typeof placement === "string"
      ? { event_name: placement, enabled: true }
      : { event_name: placement.event, enabled: placement.enabled ?? true },
  );

async function createCampaignRemote(
  api: SuperwallApi,
  input: {
    id: string;
    definition: CampaignDefinitionShape;
    applicationId: string;
    paywallOf: PaywallOf;
    onCreated?: (state: { remoteId: string; audiences: Record<string, string> }) => void;
  },
): Promise<{ remoteId: string; audiences: Record<string, string> }> {
  const { definition } = input;
  const created = await api.post<Row>("/v2/campaigns", {
    application_id: input.applicationId,
    description: (definition.name ?? titleCase(input.id)).slice(0, 191),
    ...(definition.notes === undefined ? {} : { notes: definition.notes }),
    placements: placementsOf(definition),
    audiences: definition.audiences.map((audience) =>
      audienceBody(audience, audience.id, input.paywallOf, false),
    ),
  });
  const remoteId = idOf(created);
  const remoteAudiences = rows(created.audiences);
  if (remoteId === undefined || remoteAudiences.length !== definition.audiences.length) {
    throw new Error(
      `Superwall created campaign "${input.id}" but did not answer with its audiences.`,
    );
  }
  const audiences: Record<string, string> = {};
  for (const [index, audience] of definition.audiences.entries()) {
    const id = idOf(remoteAudiences[index]);
    if (id === undefined)
      throw new Error(
        `Superwall sent no id for audience "${audience.id}" of campaign "${input.id}".`,
      );
    audiences[audience.id] = id;
  }
  input.onCreated?.({ remoteId, audiences });
  for (const [index, audience] of definition.audiences.entries()) {
    if (audience.frequencyLimit !== undefined) {
      const id = audiences[audience.id];
      await api.patch(`/v2/campaigns/${remoteId}/audiences/${id}`, {
        frequency_limit: frequencyBody(audience.frequencyLimit),
      });
    }
  }
  return { remoteId, audiences };
}

class CampaignGone extends Error {}

async function updateCampaignRemote(
  api: SuperwallApi,
  input: {
    definition: CampaignDefinitionShape;
    id: string;
    binding: CampaignBinding;
    paywallOf: PaywallOf;
    remember?: (audiences: Record<string, string>) => void;
  },
): Promise<Record<string, string>> {
  const { definition, binding } = input;
  const base = `/v2/campaigns/${binding.id}`;
  const live = await api.get<Row>(base).catch((error: unknown) => {
    if (isNotFound(error)) throw new CampaignGone(`Campaign ${binding.id} is gone.`);
    throw error;
  });
  await api.patch(base, {
    description: (definition.name ?? titleCase(input.id)).slice(0, 191),
    notes: definition.notes ?? null,
  });

  const livePlacements = rows(live.placements);
  const wanted = placementsOf(definition);
  for (const placement of wanted) {
    const existing = livePlacements.find((row) => row.event_name === placement.event_name);
    if (existing === undefined) {
      await api.post(`${base}/placements`, { ...placement, remove_from_other_campaigns: false });
    } else if (existing.enabled !== placement.enabled) {
      await api.patch(`${base}/placements/${idOf(existing)}`, { enabled: placement.enabled });
    }
  }
  for (const existing of livePlacements) {
    if (!wanted.some((placement) => placement.event_name === existing.event_name)) {
      await api.del(`${base}/placements/${idOf(existing)}`);
    }
  }

  const liveRows = rows(live.audiences);
  const liveAudiences = new Set(liveRows.map((row) => idOf(row)));
  const bound = new Set(Object.values(binding.audiences));
  const audiences: Record<string, string> = {};
  for (const audience of definition.audiences) {
    const body = audienceBody(audience, audience.id, input.paywallOf, true);
    const recorded = Object.hasOwn(binding.audiences, audience.id)
      ? binding.audiences[audience.id]
      : undefined;
    const orphan =
      recorded !== undefined && liveAudiences.has(recorded)
        ? undefined
        : liveRows.find((row) => {
            const liveId = idOf(row);
            return (
              liveId !== undefined &&
              row.description === body.description &&
              !bound.has(liveId) &&
              !Object.values(audiences).includes(liveId)
            );
          });
    const remoteId = orphan === undefined ? recorded : idOf(orphan);
    if (remoteId !== undefined && liveAudiences.has(remoteId)) {
      await api.patch(`${base}/audiences/${remoteId}`, {
        ...body,
        frequency_limit: frequencyBody(audience.frequencyLimit),
      });
      audiences[audience.id] = remoteId;
      continue;
    }
    const created = await api.post<Row>(`${base}/audiences`, body);
    const createdId = idOf(created);
    if (createdId === undefined)
      throw new Error(
        `Superwall sent no id for audience "${audience.id}" of campaign "${input.id}".`,
      );
    audiences[audience.id] = createdId;
    input.remember?.({ ...binding.audiences, ...audiences });
    if (audience.frequencyLimit !== undefined) {
      await api.patch(`${base}/audiences/${createdId}`, {
        frequency_limit: frequencyBody(audience.frequencyLimit),
      });
    }
  }
  for (const [localId, remoteId] of Object.entries(binding.audiences)) {
    if (Object.hasOwn(audiences, localId) || !liveAudiences.has(remoteId)) continue;
    await api.del(`${base}/audiences/${remoteId}`);
  }
  await api.put(`${base}/audiences/order`, {
    audience_ids: definition.audiences.map((audience) => audiences[audience.id] as string),
  });
  return audiences;
}

export async function pushCampaigns(
  api: SuperwallApi,
  input: {
    superwallDir: string;
    sandbox: string;
    projectId: string;
    apps: Record<string, string>;
    campaigns: readonly CampaignFile[];
    explicitPlatforms?: readonly string[];
  },
  say: Say,
): Promise<void> {
  const liveCache = new Map<string, Row[]>();
  const claimed = new Set<string>();
  for (const bindings of Object.values(
    readTarget(input.superwallDir, input.sandbox).campaigns ?? {},
  )) {
    for (const binding of Object.values(bindings)) claimed.add(binding.id);
  }
  const adoptCampaign = async (
    applicationId: string,
    definition: CampaignDefinitionShape,
    id: string,
  ): Promise<CampaignBinding | undefined> => {
    let live = liveCache.get(applicationId);
    if (live === undefined) {
      live = (
        await listResource(api, "campaigns", { projectId: input.projectId, applicationId })
      ).filter((row) => row.archived !== true);
      liveCache.set(applicationId, live);
    }
    const description = (definition.name ?? titleCase(id)).slice(0, 191);
    const events = new Set(placementsOf(definition).map((placement) => placement.event_name));
    const candidates = live.filter((row) => {
      const remoteId = idOf(row);
      return remoteId !== undefined && !claimed.has(remoteId);
    });
    const read = (row: Row) =>
      api.get<Row>(`/v2/campaigns/${encodeURIComponent(idOf(row) as string)}`);
    let chosen: { remoteId: string; full: Row } | undefined;
    const byName = candidates.find((row) => row.description === description);
    if (byName !== undefined) {
      chosen = { remoteId: idOf(byName) as string, full: await read(byName) };
    } else {
      for (const row of candidates) {
        const full = await read(row);
        if (rows(full.placements).some((placement) => events.has(placement.event_name as string))) {
          chosen = { remoteId: idOf(row) as string, full };
          break;
        }
      }
    }
    if (chosen === undefined) return undefined;
    const { remoteId, full } = chosen;
    const audiences: Record<string, string> = {};
    const liveAudiences = rows(full.audiences);
    const taken = () => Object.values(audiences);
    for (const audience of definition.audiences) {
      const wanted = audience.name ?? titleCase(audience.id);
      const match = liveAudiences.find(
        (row) => row.description === wanted && !taken().includes(idOf(row) as string),
      );
      const matchId = match === undefined ? undefined : idOf(match);
      if (matchId !== undefined) audiences[audience.id] = matchId;
    }
    const blank = liveAudiences.filter((row) => {
      const text = row.description;
      return (
        (text === undefined || text === null || text === "") &&
        !taken().includes(idOf(row) as string)
      );
    });
    for (const audience of definition.audiences) {
      if (Object.hasOwn(audiences, audience.id)) continue;
      const next = blank.shift();
      const nextId = next === undefined ? undefined : idOf(next);
      if (nextId !== undefined) audiences[audience.id] = nextId;
    }
    for (const [index, row] of liveAudiences.entries()) {
      const liveId = idOf(row);
      if (liveId !== undefined && !taken().includes(liveId))
        audiences[`__adopted_${index}__`] = liveId;
    }
    claimed.add(remoteId);
    return { id: remoteId, audiences };
  };
  for (const { id, definition } of input.campaigns) {
    let pushedAny = false;
    for (const [platform, applicationId] of Object.entries(input.apps)) {
      if (definition.platforms !== undefined && !(definition.platforms as readonly string[]).includes(platform)) continue;
      const target = readTarget(input.superwallDir, input.sandbox);
      const paywallOf: PaywallOf = (surfaceId) =>
        target.paywalls[surfaceId]?.[platform]?.paywallId ??
        target.funnels[surfaceId]?.[platform]?.paywallId;
      const missing = missingPaywalls(definition, paywallOf);
      if (missing.length > 0) {
        say(`campaigns/${id} skipped on ${platform}: ${missing.join(", ")} not pushed there`);
        continue;
      }
      const desired = {
        name: definition.name,
        notes: definition.notes,
        placements: placementsOf(definition),
        audiences: definition.audiences.map((audience) => ({
          id: audience.id,
          ...audienceBody(audience, audience.id, paywallOf, true),
          frequency_limit: frequencyBody(audience.frequencyLimit),
        })),
        applicationId,
      };
      const digest = digestOf(desired);
      const recorded = target.campaigns?.[id]?.[platform];
      const binding = recorded ?? (await adoptCampaign(applicationId, definition, id));
      if (binding?.digest === digest) {
        say(`campaigns/${id} unchanged on ${platform}`);
        pushedAny = true;
        continue;
      }
      if (binding !== undefined) {
        writeCampaignState(
          input.superwallDir,
          id,
          platform,
          { id: binding.id, audiences: binding.audiences },
          input.sandbox,
        );
        try {
          const audiences = await updateCampaignRemote(api, {
            definition,
            id,
            binding,
            paywallOf,
            remember: (known) => {
              writeCampaignState(
                input.superwallDir,
                id,
                platform,
                { id: binding.id, audiences: known },
                input.sandbox,
              );
            },
          });
          writeCampaignState(
            input.superwallDir,
            id,
            platform,
            { id: binding.id, audiences, digest },
            input.sandbox,
          );
          say(`campaigns/${id} updated on ${platform}`);
          pushedAny = true;
          continue;
        } catch (error) {
          if (!(error instanceof CampaignGone)) throw error;
        }
      }
      const created = await createCampaignRemote(api, {
        id,
        definition,
        applicationId,
        paywallOf,
        onCreated: (state) =>
          writeCampaignState(
            input.superwallDir,
            id,
            platform,
            { id: state.remoteId, audiences: state.audiences, digest: "" },
            input.sandbox,
          ),
      });
      writeCampaignState(
        input.superwallDir,
        id,
        platform,
        { id: created.remoteId, audiences: created.audiences, digest },
        input.sandbox,
      );
      say(`campaigns/${id} created on ${platform}`);
      pushedAny = true;
    }
    if (!pushedAny) {
      say(`campaigns/${id} was not pushed: no platform has all the paywalls it shows`);
    }
  }
}
