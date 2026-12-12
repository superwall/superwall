import type { CampaignDefinition } from "../config/campaign";
import type { ProductDefinition } from "../config/product";
import type { DiscoveredSurface } from "../discover";

export type ResourceInput<TName extends string> = {
  [K in TName]: string;
} & { definition: unknown };

export type CheckedCampaign = { id: string; definition: CampaignDefinition };
export type CheckedProduct = { name: string; definition: ProductDefinition };

export type CheckedResources = {
  campaigns: CheckedCampaign[];
  products: CheckedProduct[];
  diagnostics: string[];
};

const KEBAB = /^[a-z0-9][a-z0-9-]*$/;
const CURRENCY = /^[A-Z]{3}$/;
const STRIPE_PRICE = /^(test|live):price_[^:]+/;
const DESCRIPTION_LIMIT = 191;

const STORES = new Set(["app_store", "play_store", "stripe", "custom"]);
const PERIODS = new Set(["day", "week", "month", "year"]);
const OPTIMIZATIONS = new Set(["none", "ucb1_bandit"]);
const LOGICAL = new Set(["and", "or"]);
const CALLERS = new Set(["device", "user", "params", "computed"]);
const COMPUTED = new Set([
  "minutesSince",
  "hoursSince",
  "daysSince",
  "placementsInHour",
  "placementsInDay",
  "placementsInWeek",
  "placementsInMonth",
  "placementsSinceInstall",
]);
const COMPARISONS = new Set([
  "eq",
  "neq",
  "c",
  "nc",
  "gt",
  "gte",
  "lt",
  "lte",
  "t",
  "f",
  "null",
  "nnull",
]);
const LITERALS = new Set(["number", "string", "boolean"]);
const ENTITLEMENT_STATUSES = new Set([
  "active",
  "inactive",
  "will_not_renew",
  "in_trial",
  "expired",
  "in_billing_retry",
]);
const ENTITLEMENT_RULES = new Set([
  "no_active_entitlements",
  "always_true",
  "entitlement_conditions",
  "any_will_not_renew",
  "any_in_trial",
  "any_expired_no_active",
  "any_active_subs_auto_renew_disabled",
  "any_in_billing_retry",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const isWhole = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

const isMember = (set: ReadonlySet<string>, value: unknown): boolean =>
  typeof value === "string" && set.has(value);

const show = (value: unknown): string => JSON.stringify(value) ?? String(value);

const report = (label: string, problems: readonly string[]): string =>
  problems.length === 1
    ? `${label}: ${problems[0]}`
    : [`${label}:`, ...problems.map((problem) => `  - ${problem}`)].join("\n");

const operandProblems = (operand: unknown, at: string, literals: boolean): string[] => {
  if (!isRecord(operand)) return [`${at} must be an object`];
  if (operand.type === "property") {
    return isText(operand.value)
      ? []
      : [`${at}.value must name a property, like "device.appVersion"`];
  }
  if (operand.type === "computed_function") {
    const problems: string[] = [];
    if (!isMember(CALLERS, operand.caller)) {
      problems.push(`${at}.caller must be one of ${[...CALLERS].join(", ")}`);
    }
    if (!isMember(COMPUTED, operand.name)) {
      problems.push(`${at}.name must be one of ${[...COMPUTED].join(", ")}`);
    }
    if (typeof operand.args !== "string") problems.push(`${at}.args must be a string`);
    return problems;
  }
  if (literals && isMember(LITERALS, operand.type)) {
    return typeof operand.value === "string" ? [] : [`${at}.value must be a string`];
  }
  const kinds = literals
    ? "property, computed_function, number, string or boolean"
    : "property or computed_function";
  return [`${at}.type must be ${kinds}`];
};

const conditionProblems = (condition: unknown, at: string): string[] => {
  if (!isRecord(condition)) return [`${at} must be an object`];
  if (condition.type === "group") return groupProblems(condition, at);
  if (condition.type !== "condition") return [`${at}.type must be "condition" or "group"`];
  return [
    ...operandProblems(condition.lhs, `${at}.lhs`, false),
    ...(isMember(COMPARISONS, condition.operator)
      ? []
      : [`${at}.operator must be one of ${[...COMPARISONS].join(", ")}`]),
    ...operandProblems(condition.rhs, `${at}.rhs`, true),
  ];
};

const groupProblems = (group: Record<string, unknown>, at: string): string[] => {
  const problems = isMember(LOGICAL, group.operator)
    ? []
    : [`${at}.operator must be "and" or "or"`];
  if (!Array.isArray(group.conditions)) return [...problems, `${at}.conditions must be a list`];
  return [
    ...problems,
    ...group.conditions.flatMap((condition, index) =>
      conditionProblems(condition, `${at}.conditions[${index}]`),
    ),
  ];
};

const entitlementProblems = (gate: unknown, at: string): string[] => {
  if (!isRecord(gate) || gate.type !== "entitlement" || !isRecord(gate.rule)) {
    return [`${at} must be { type: "entitlement", rule: { type: … } }`];
  }
  const { rule } = gate;
  if (!isMember(ENTITLEMENT_RULES, rule.type)) {
    return [`${at}.rule.type must be one of ${[...ENTITLEMENT_RULES].join(", ")}`];
  }
  if (rule.type !== "entitlement_conditions") return [];
  if (!Array.isArray(rule.conditions)) return [`${at}.rule.conditions must be a list`];
  return rule.conditions.flatMap((condition, index) => {
    const where = `${at}.rule.conditions[${index}]`;
    if (!isRecord(condition) || condition.type !== "entitlement_condition") {
      return [`${where} must be { type: "entitlement_condition", identifier, status }`];
    }
    return [
      ...(isText(condition.identifier) ? [] : [`${where}.identifier must name an entitlement`]),
      ...(isMember(ENTITLEMENT_STATUSES, condition.status)
        ? []
        : [`${where}.status must be one of ${[...ENTITLEMENT_STATUSES].join(", ")}`]),
    ];
  });
};

const ruleProblems = (rule: unknown, at: string): string[] => {
  if (!isRecord(rule)) return [`${at} must be { operator, conditions }`];
  return [
    ...groupProblems(rule, at),
    ...(rule.entitlements === undefined
      ? []
      : entitlementProblems(rule.entitlements, `${at}.entitlements`)),
  ];
};

type PaywallLookup = (id: string) => string | undefined;

const paywallLookup = (
  surfaces: readonly Pick<DiscoveredSurface, "kind" | "id">[],
): PaywallLookup => {
  return (id) => {
    const kinds = surfaces
      .filter((surface) => surface.id === id)
      .map((surface) => `${surface.kind}s/${id}`);
    if (kinds.length === 0)
      return `names paywall "${id}", which is not a directory in paywalls/ or funnels/`;
    if (kinds.length > 1) return `names "${id}", which is both ${kinds.join(" and ")} — rename one`;
    return undefined;
  };
};

const variantProblems = (variants: unknown, at: string, lookup: PaywallLookup): string[] => {
  if (!Array.isArray(variants) || variants.length === 0)
    return [`${at} needs at least one variant`];
  const problems: string[] = [];
  const paywalls = new Set<string>();
  let holdouts = 0;
  let total = 0;
  let summable = true;
  variants.forEach((variant: unknown, index) => {
    const where = `${at}[${index}]`;
    if (!isRecord(variant)) {
      problems.push(`${where} must be { paywall, percentage } or { holdout: true, percentage }`);
      summable = false;
      return;
    }
    if (variant.holdout === true && variant.paywall !== undefined) {
      problems.push(
        `${where} is a holdout and names a paywall — a holdout shows no paywall, so drop one`,
      );
    } else if (variant.holdout === true) {
      holdouts += 1;
    } else if (typeof variant.paywall === "string") {
      const missing = lookup(variant.paywall);
      if (missing) problems.push(`${where} ${missing}`);
      if (paywalls.has(variant.paywall))
        problems.push(`${where} repeats paywall "${variant.paywall}" — give it one variant`);
      paywalls.add(variant.paywall);
    } else {
      problems.push(`${where} must name a paywall, or be a holdout (holdout: true)`);
    }
    if (isWhole(variant.percentage, 0, 100)) {
      total += variant.percentage;
    } else {
      problems.push(
        `${where}.percentage must be a whole number from 0 to 100, not ${show(variant.percentage)}`,
      );
      summable = false;
    }
  });
  if (holdouts > 1) problems.push(`${at} has ${holdouts} holdouts — an audience has at most one`);
  if (summable && total !== 100) problems.push(`${at} percentages add up to ${total}, not 100`);
  return problems;
};

const audienceProblems = (
  audience: unknown,
  at: string,
  ids: Set<string>,
  lookup: PaywallLookup,
): string[] => {
  if (!isRecord(audience)) return [`${at} must be an object`];
  const problems: string[] = [];
  const label = typeof audience.id === "string" ? `audience "${audience.id}"` : at;
  if (typeof audience.id !== "string" || !KEBAB.test(audience.id)) {
    problems.push(
      `${at}.id must be lowercase kebab-case, like "new-users", and stay the same across edits`,
    );
  } else if (ids.has(audience.id)) {
    problems.push(
      `${at}.id "${audience.id}" is used twice — audience ids are unique in a campaign`,
    );
  } else {
    ids.add(audience.id);
  }
  if (audience.name !== undefined && audience.name !== "" && !isText(audience.name))
    problems.push(`${label} name must be text, or "" for none`);
  if (audience.enabled !== undefined && typeof audience.enabled !== "boolean") {
    problems.push(`${label} enabled must be true or false`);
  }
  if (audience.optimization !== undefined && !isMember(OPTIMIZATIONS, audience.optimization)) {
    problems.push(`${label} optimization must be "none" or "ucb1_bandit"`);
  }
  if (audience.frequencyLimit !== undefined && !isWhole(audience.frequencyLimit, 1, 100)) {
    problems.push(`${label} frequencyLimit must be a whole number from 1 to 100`);
  }
  if (audience.rule !== undefined) problems.push(...ruleProblems(audience.rule, `${label} rule`));
  problems.push(...variantProblems(audience.variants, `${label} variants`, lookup));
  return problems;
};

const placementName = (placement: unknown): string | undefined => {
  if (isText(placement)) return placement;
  if (isRecord(placement) && isText(placement.event)) return placement.event;
  return undefined;
};

const placementProblems = (placements: unknown, events: string[]): string[] => {
  if (!Array.isArray(placements) || placements.length === 0) {
    return ["placements needs at least one placement — nothing would trigger this campaign"];
  }
  const problems: string[] = [];
  placements.forEach((placement: unknown, index) => {
    const name = placementName(placement);
    if (name === undefined) {
      problems.push(`placements[${index}] must be an event name, or { event, enabled }`);
      return;
    }
    if (
      isRecord(placement) &&
      placement.enabled !== undefined &&
      typeof placement.enabled !== "boolean"
    ) {
      problems.push(`placement "${name}" enabled must be true or false`);
    }
    if (events.includes(name)) {
      problems.push(`placement "${name}" is listed twice`);
      return;
    }
    events.push(name);
  });
  return problems;
};

const PLATFORM_NAMES = ["ios", "android", "web"];

const platformsOf = (definition: unknown): string[] =>
  isRecord(definition) && Array.isArray(definition.platforms)
    ? definition.platforms.filter((p): p is string => typeof p === "string")
    : PLATFORM_NAMES;

const campaignProblems = (
  definition: unknown,
  lookup: PaywallLookup,
  events: string[],
): string[] => {
  if (!isRecord(definition))
    return ["must export default defineCampaign({ placements, audiences })"];
  const problems: string[] = [];
  if (
    definition.name !== undefined &&
    (!isText(definition.name) || definition.name.length > DESCRIPTION_LIMIT)
  ) {
    problems.push(`name must be text of at most ${DESCRIPTION_LIMIT} characters`);
  }
  if (definition.notes !== undefined && typeof definition.notes !== "string")
    problems.push("notes must be text");
  if (
    definition.platforms !== undefined &&
    (!Array.isArray(definition.platforms) ||
      definition.platforms.length === 0 ||
      definition.platforms.some(
        (p: unknown) => typeof p !== "string" || !PLATFORM_NAMES.includes(p),
      ))
  )
    problems.push(`platforms must list at least one of ${PLATFORM_NAMES.join(", ")}`);
  problems.push(...placementProblems(definition.placements, events));
  if (!Array.isArray(definition.audiences) || definition.audiences.length === 0) {
    problems.push("audiences needs at least one audience");
    return problems;
  }
  const ids = new Set<string>();
  definition.audiences.forEach((audience: unknown, index) => {
    problems.push(...audienceProblems(audience, `audiences[${index}]`, ids, lookup));
  });
  return problems;
};

const productProblems = (definition: unknown): string[] => {
  if (!isRecord(definition))
    return ["must export default defineProduct({ identifier, store, entitlements })"];
  const problems: string[] = [];
  if (!isText(definition.identifier))
    problems.push("identifier must be the product's store identifier");
  if (!isMember(STORES, definition.store)) {
    problems.push(`store must be one of ${[...STORES].join(", ")}, not ${show(definition.store)}`);
  } else if (
    definition.store === "stripe" &&
    isText(definition.identifier) &&
    !STRIPE_PRICE.test(definition.identifier)
  ) {
    problems.push(
      `a Stripe product's identifier is its price, test:price_… or live:price_…, not "${definition.identifier}"`,
    );
  }
  if (definition.name !== undefined && !isText(definition.name)) problems.push("name must be text");
  if (definition.price !== undefined) {
    const { price } = definition;
    if (
      !isRecord(price) ||
      !isWhole(price.amount, 0) ||
      typeof price.currency !== "string" ||
      !CURRENCY.test(price.currency)
    ) {
      problems.push(
        'price must be { amount, currency }: a whole amount in the smallest unit (999 for $9.99) and an ISO code like "USD"',
      );
    }
  }
  if (definition.subscription !== undefined) {
    const { subscription } = definition;
    if (!isRecord(subscription) || !isMember(PERIODS, subscription.period)) {
      problems.push(`subscription.period must be one of ${[...PERIODS].join(", ")}`);
    } else {
      if (subscription.periodCount !== undefined && !isWhole(subscription.periodCount, 1)) {
        problems.push("subscription.periodCount must be a whole number of 1 or more");
      }
      if (subscription.trialDays !== undefined && !isWhole(subscription.trialDays, 0)) {
        problems.push("subscription.trialDays must be a whole number of days");
      }
    }
  }
  if (!Array.isArray(definition.entitlements)) {
    problems.push('entitlements must list the entitlements it grants, like ["pro"]');
  } else {
    const seen = new Set<string>();
    definition.entitlements.forEach((entitlement: unknown, index) => {
      if (!isText(entitlement)) {
        problems.push(`entitlements[${index}] must name an entitlement`);
      } else if (seen.has(entitlement)) {
        problems.push(`entitlement "${entitlement}" is listed twice`);
      } else {
        seen.add(entitlement);
      }
    });
  }
  return problems;
};

const sharedReport = (what: string, owners: Map<string, string[]>, rule: string): string[] =>
  [...owners]
    .filter(([, files]) => files.length > 1)
    .map(([name, files]) => `${what} "${name}" is in ${files.join(" and ")} — ${rule}`);

const clashing = (owners: Map<string, string[]>): Set<string> =>
  new Set([...owners.values()].filter((files) => files.length > 1).flat());

export const validateResources = (
  surfaces: readonly Pick<DiscoveredSurface, "kind" | "id">[],
  campaigns: readonly ResourceInput<"id">[],
  products: readonly ResourceInput<"name">[],
): CheckedResources => {
  const diagnostics: string[] = [];
  const lookup = paywallLookup(surfaces);
  const placementOwners = new Map<string, string[]>();
  const placementPlatforms = new Map<string, { owner: string; platforms: string[] }[]>();
  const checkedCampaigns: CheckedCampaign[] = [];
  for (const campaign of campaigns) {
    const label = `campaigns/${campaign.id}/campaign.ts`;
    const events: string[] = [];
    const problems = campaignProblems(campaign.definition, lookup, events);
    for (const event of events) {
      const owner = `campaigns/${campaign.id}`;
      const rows = placementPlatforms.get(event) ?? [];
      const platforms = platformsOf(campaign.definition);
      const overlapping = rows.filter((row) => row.platforms.some((p) => platforms.includes(p)));
      if (overlapping.length > 0) {
        placementOwners.set(event, [
          ...new Set([
            ...(placementOwners.get(event) ?? overlapping.map((r) => r.owner)),
            ...overlapping.map((r) => r.owner),
            owner,
          ]),
        ]);
      }
      rows.push({ owner, platforms });
      placementPlatforms.set(event, rows);
    }
    if (problems.length > 0) {
      diagnostics.push(report(label, problems));
      continue;
    }
    checkedCampaigns.push({
      id: campaign.id,
      definition: campaign.definition as CampaignDefinition,
    });
  }

  const identifierOwners = new Map<string, Map<string, string[]>>();
  const checkedProducts: CheckedProduct[] = [];
  for (const product of products) {
    const label = `products/${product.name}.ts`;
    const problems = productProblems(product.definition);
    if (isRecord(product.definition) && isText(product.definition.identifier)) {
      const { identifier } = product.definition;
      const store = String(product.definition.store);
      const owners = identifierOwners.get(store) ?? new Map<string, string[]>();
      owners.set(identifier, [...(owners.get(identifier) ?? []), label]);
      identifierOwners.set(store, owners);
    }
    if (problems.length > 0) {
      diagnostics.push(report(label, problems));
      continue;
    }
    checkedProducts.push({
      name: product.name,
      definition: product.definition as ProductDefinition,
    });
  }

  const placementClashes = sharedReport(
    "placement",
    placementOwners,
    "a placement triggers one campaign",
  );
  const identifierClashes = [...identifierOwners.values()].flatMap((owners) =>
    sharedReport("product", owners, "declare each product once"),
  );
  const campaignClash = clashing(placementOwners);
  const productClash = new Set(
    [...identifierOwners.values()].flatMap((owners) => [...clashing(owners)]),
  );
  diagnostics.push(...placementClashes, ...identifierClashes);

  return {
    campaigns: checkedCampaigns.filter(
      (campaign) => !campaignClash.has(`campaigns/${campaign.id}`),
    ),
    products: checkedProducts.filter((product) => !productClash.has(`products/${product.name}.ts`)),
    diagnostics,
  };
};
