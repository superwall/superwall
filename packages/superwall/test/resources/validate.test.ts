import { describe, expect, it } from "vitest";
import { defineCampaign, defineProduct } from "../../src/config";
import { validateResources } from "../../src/resources/validate";

const surfaces = [
  { kind: "paywall" as const, id: "onboarding" },
  { kind: "paywall" as const, id: "annual" },
  { kind: "paywall" as const, id: "shared" },
  { kind: "funnel" as const, id: "shared" },
  { kind: "funnel" as const, id: "web-offer" },
];

const onboarding = defineCampaign({
  name: "Onboarding",
  notes: "First launch",
  placements: ["onboarding_end", { event: "app_open", enabled: false }],
  audiences: [
    {
      id: "returning",
      name: "Returning users",
      enabled: true,
      optimization: "ucb1_bandit",
      frequencyLimit: 2,
      rule: {
        operator: "and",
        conditions: [
          {
            type: "condition",
            lhs: { type: "property", value: "user.seed" },
            operator: "lt",
            rhs: { type: "number", value: "50" },
          },
          {
            type: "group",
            operator: "or",
            conditions: [
              {
                type: "condition",
                lhs: {
                  type: "computed_function",
                  caller: "computed",
                  name: "daysSince",
                  args: "install",
                },
                operator: "gte",
                rhs: { type: "property", value: "params.days" },
              },
            ],
          },
        ],
        entitlements: {
          type: "entitlement",
          rule: {
            type: "entitlement_conditions",
            conditions: [{ type: "entitlement_condition", identifier: "pro", status: "inactive" }],
          },
        },
      },
      variants: [
        { paywall: "onboarding", percentage: 45 },
        { paywall: "annual", percentage: 45 },
        { holdout: true, percentage: 10 },
      ],
    },
    {
      id: "everyone",
      rule: {
        operator: "and",
        conditions: [],
        entitlements: { type: "entitlement", rule: { type: "no_active_entitlements" } },
      },
      variants: [{ paywall: "web-offer", percentage: 100 }],
    },
  ],
});

const pro = defineProduct({
  identifier: "com.app.pro.annual",
  store: "app_store",
  name: "Pro Annual",
  price: { amount: 4999, currency: "USD" },
  subscription: { period: "year", periodCount: 1, trialDays: 7 },
  entitlements: ["pro"],
});

const check = (campaign: unknown, product?: unknown) =>
  validateResources(
    surfaces,
    campaign === undefined ? [] : [{ id: "onboarding", definition: campaign }],
    product === undefined ? [] : [{ name: "pro", definition: product }],
  );

const valid = (overrides: Record<string, unknown>) => ({ ...onboarding, ...overrides });

const audience = (overrides: Record<string, unknown>) => ({
  id: "only",
  variants: [{ paywall: "onboarding", percentage: 100 }],
  ...overrides,
});

describe("validateResources", () => {
  it("passes a complete campaign and product through untouched", () => {
    const result = check(onboarding, pro);
    expect(result.diagnostics).toEqual([]);
    expect(result.campaigns).toEqual([{ id: "onboarding", definition: onboarding }]);
    expect(result.products).toEqual([{ name: "pro", definition: pro }]);
  });

  it("lets an audience be left unnamed with an empty name", () => {
    expect(check(valid({ audiences: [audience({ name: "" })] })).diagnostics).toEqual([]);
  });

  it("refuses a file that does not export an object", () => {
    expect(check("nope").diagnostics).toEqual([
      "campaigns/onboarding/campaign.ts: must export default defineCampaign({ placements, audiences })",
    ]);
    expect(check(undefined, [1]).diagnostics).toEqual([
      "products/pro.ts: must export default defineProduct({ identifier, store, entitlements })",
    ]);
  });

  it("lists every problem of one campaign in one diagnostic", () => {
    const result = check({
      name: "",
      notes: 3,
      placements: ["a", "a", { event: "b", enabled: "yes" }, 7],
      audiences: [],
    });
    expect(result.campaigns).toEqual([]);
    expect(result.diagnostics).toEqual([
      [
        "campaigns/onboarding/campaign.ts:",
        "  - name must be text of at most 191 characters",
        "  - notes must be text",
        '  - placement "a" is listed twice',
        '  - placement "b" enabled must be true or false',
        "  - placements[3] must be an event name, or { event, enabled }",
        "  - audiences needs at least one audience",
      ].join("\n"),
    ]);
  });

  it("refuses a campaign nothing triggers or that names too long", () => {
    expect(
      check(valid({ name: "x".repeat(192), placements: [], audiences: undefined })).diagnostics,
    ).toEqual([
      [
        "campaigns/onboarding/campaign.ts:",
        "  - name must be text of at most 191 characters",
        "  - placements needs at least one placement — nothing would trigger this campaign",
        "  - audiences needs at least one audience",
      ].join("\n"),
    ]);
  });

  it("checks audience ids, settings and variants", () => {
    const result = check(
      valid({
        audiences: [
          "nope",
          audience({
            id: "Bad Id",
            name: "  ",
            enabled: 1,
            optimization: "best",
            frequencyLimit: 101,
          }),
          audience({ id: "dup" }),
          audience({ id: "dup" }),
          audience({ id: "none", variants: [] }),
          audience({
            id: "split",
            variants: [
              { paywall: "missing", percentage: 50 },
              { paywall: "shared", percentage: 30 },
              { paywall: "annual", percentage: 10 },
              { paywall: "annual", percentage: 5 },
              { holdout: true, percentage: 1 },
              { holdout: true, percentage: 1 },
            ],
          }),
          audience({
            id: "broken",
            variants: [
              7,
              { percentage: 50 },
              { paywall: "annual", percentage: 1.5 },
              { holdout: true, paywall: "annual", percentage: 0 },
            ],
          }),
        ],
      }),
    );
    expect(result.diagnostics).toEqual([
      [
        "campaigns/onboarding/campaign.ts:",
        "  - audiences[0] must be an object",
        '  - audiences[1].id must be lowercase kebab-case, like "new-users", and stay the same across edits',
        '  - audience "Bad Id" name must be text, or "" for none',
        '  - audience "Bad Id" enabled must be true or false',
        '  - audience "Bad Id" optimization must be "none" or "ucb1_bandit"',
        '  - audience "Bad Id" frequencyLimit must be a whole number from 1 to 100',
        '  - audiences[3].id "dup" is used twice — audience ids are unique in a campaign',
        '  - audience "none" variants needs at least one variant',
        '  - audience "split" variants[0] names paywall "missing", which is not a directory in paywalls/ or funnels/',
        '  - audience "split" variants[1] names "shared", which is both paywalls/shared and funnels/shared — rename one',
        '  - audience "split" variants[3] repeats paywall "annual" — give it one variant',
        '  - audience "split" variants has 2 holdouts — an audience has at most one',
        '  - audience "split" variants percentages add up to 97, not 100',
        '  - audience "broken" variants[0] must be { paywall, percentage } or { holdout: true, percentage }',
        '  - audience "broken" variants[1] must name a paywall, or be a holdout (holdout: true)',
        '  - audience "broken" variants[2].percentage must be a whole number from 0 to 100, not 1.5',
        '  - audience "broken" variants[3] is a holdout and names a paywall — a holdout shows no paywall, so drop one',
      ].join("\n"),
    ]);
  });

  it("names an audience by position when it has no id, and shows a missing value", () => {
    expect(
      check(valid({ audiences: [{ variants: [{ paywall: "onboarding" }] }] })).diagnostics,
    ).toEqual([
      [
        "campaigns/onboarding/campaign.ts:",
        '  - audiences[0].id must be lowercase kebab-case, like "new-users", and stay the same across edits',
        "  - audiences[0] variants[0].percentage must be a whole number from 0 to 100, not undefined",
      ].join("\n"),
    ]);
  });

  it("checks rule conditions against the rule editor's shape", () => {
    const rule = (value: unknown) =>
      check(valid({ audiences: [audience({ rule: value })] })).diagnostics;
    expect(rule("all")).toEqual([
      'campaigns/onboarding/campaign.ts: audience "only" rule must be { operator, conditions }',
    ]);
    expect(rule({ operator: "xor", conditions: "x" })).toEqual([
      [
        "campaigns/onboarding/campaign.ts:",
        '  - audience "only" rule.operator must be "and" or "or"',
        '  - audience "only" rule.conditions must be a list',
      ].join("\n"),
    ]);
    expect(
      rule({
        operator: "and",
        conditions: [
          null,
          { type: "nope" },
          { type: "condition", lhs: 1, operator: "is", rhs: { type: "string", value: 1 } },
          {
            type: "condition",
            lhs: { type: "property", value: "" },
            operator: "eq",
            rhs: { type: "date" },
          },
          {
            type: "condition",
            lhs: { type: "number", value: "1" },
            operator: "t",
            rhs: { type: "boolean", value: "true" },
          },
          {
            type: "condition",
            lhs: { type: "computed_function", caller: "app", name: "yearsSince" },
            operator: "eq",
            rhs: { type: "number", value: "1" },
          },
          { type: "group", operator: "and", conditions: [{ type: "nope" }] },
        ],
      }),
    ).toEqual([
      [
        "campaigns/onboarding/campaign.ts:",
        '  - audience "only" rule.conditions[0] must be an object',
        '  - audience "only" rule.conditions[1].type must be "condition" or "group"',
        '  - audience "only" rule.conditions[2].lhs must be an object',
        '  - audience "only" rule.conditions[2].operator must be one of eq, neq, c, nc, gt, gte, lt, lte, t, f, null, nnull',
        '  - audience "only" rule.conditions[2].rhs.value must be a string',
        '  - audience "only" rule.conditions[3].lhs.value must name a property, like "device.appVersion"',
        '  - audience "only" rule.conditions[3].rhs.type must be property, computed_function, number, string or boolean',
        '  - audience "only" rule.conditions[4].lhs.type must be property or computed_function',
        '  - audience "only" rule.conditions[5].lhs.caller must be one of device, user, params, computed',
        '  - audience "only" rule.conditions[5].lhs.name must be one of minutesSince, hoursSince, daysSince, placementsInHour, placementsInDay, placementsInWeek, placementsInMonth, placementsSinceInstall',
        '  - audience "only" rule.conditions[5].lhs.args must be a string',
        '  - audience "only" rule.conditions[6].conditions[0].type must be "condition" or "group"',
      ].join("\n"),
    ]);
  });

  it("checks the entitlement gate", () => {
    const gate = (entitlements: unknown) =>
      check(
        valid({
          audiences: [audience({ rule: { operator: "and", conditions: [], entitlements } })],
        }),
      ).diagnostics;
    expect(gate("pro")).toEqual([
      'campaigns/onboarding/campaign.ts: audience "only" rule.entitlements must be { type: "entitlement", rule: { type: … } }',
    ]);
    expect(gate({ type: "entitlement", rule: { type: "maybe" } })).toEqual([
      'campaigns/onboarding/campaign.ts: audience "only" rule.entitlements.rule.type must be one of no_active_entitlements, always_true, entitlement_conditions, any_will_not_renew, any_in_trial, any_expired_no_active, any_active_subs_auto_renew_disabled, any_in_billing_retry',
    ]);
    expect(gate({ type: "entitlement", rule: { type: "entitlement_conditions" } })).toEqual([
      'campaigns/onboarding/campaign.ts: audience "only" rule.entitlements.rule.conditions must be a list',
    ]);
    expect(
      gate({
        type: "entitlement",
        rule: {
          type: "entitlement_conditions",
          conditions: [null, { type: "entitlement_condition", identifier: "", status: "gone" }],
        },
      }),
    ).toEqual([
      [
        "campaigns/onboarding/campaign.ts:",
        '  - audience "only" rule.entitlements.rule.conditions[0] must be { type: "entitlement_condition", identifier, status }',
        '  - audience "only" rule.entitlements.rule.conditions[1].identifier must name an entitlement',
        '  - audience "only" rule.entitlements.rule.conditions[1].status must be one of active, inactive, will_not_renew, in_trial, expired, in_billing_retry',
      ].join("\n"),
    ]);
  });

  it("refuses one placement in two campaigns and drops both", () => {
    const other = valid({ placements: ["onboarding_end"] });
    const result = validateResources(
      surfaces,
      [
        { id: "onboarding", definition: onboarding },
        { id: "winback", definition: other },
        { id: "broken", definition: { placements: ["onboarding_end"], audiences: [] } },
      ],
      [],
    );
    expect(result.campaigns).toEqual([]);
    expect(result.diagnostics).toEqual([
      "campaigns/broken/campaign.ts: audiences needs at least one audience",
      'placement "onboarding_end" is in campaigns/onboarding and campaigns/winback and campaigns/broken — a placement triggers one campaign',
    ]);
  });

  it("never takes a list for a store", () => {
    const [diagnostic] = check(undefined, {
      identifier: "not-a-stripe-price",
      store: ["stripe"],
      entitlements: ["pro"],
    }).diagnostics;
    expect(diagnostic).toContain(
      'store must be one of app_store, play_store, stripe, custom, not ["stripe"]',
    );
  });

  it("checks every product field", () => {
    const problems = (product: unknown) => check(undefined, product).diagnostics;
    expect(
      problems({
        identifier: "",
        store: "amazon",
        name: 4,
        price: { amount: 9.99, currency: "usd" },
        subscription: { period: "decade" },
        entitlements: "pro",
      }),
    ).toEqual([
      [
        "products/pro.ts:",
        "  - identifier must be the product's store identifier",
        '  - store must be one of app_store, play_store, stripe, custom, not "amazon"',
        "  - name must be text",
        '  - price must be { amount, currency }: a whole amount in the smallest unit (999 for $9.99) and an ISO code like "USD"',
        "  - subscription.period must be one of day, week, month, year",
        '  - entitlements must list the entitlements it grants, like ["pro"]',
      ].join("\n"),
    ]);
    expect(
      problems({
        identifier: "price_123",
        store: "stripe",
        price: "free",
        subscription: { period: "month", periodCount: 0, trialDays: -1 },
        entitlements: ["pro", "pro", ""],
      }),
    ).toEqual([
      [
        "products/pro.ts:",
        '  - a Stripe product\'s identifier is its price, test:price_… or live:price_…, not "price_123"',
        '  - price must be { amount, currency }: a whole amount in the smallest unit (999 for $9.99) and an ISO code like "USD"',
        "  - subscription.periodCount must be a whole number of 1 or more",
        "  - subscription.trialDays must be a whole number of days",
        '  - entitlement "pro" is listed twice',
        "  - entitlements[2] must name an entitlement",
      ].join("\n"),
    ]);
    expect(
      problems({
        identifier: "test:price_123",
        store: "stripe",
        subscription: null,
        entitlements: [],
      }),
    ).toEqual(["products/pro.ts: subscription.period must be one of day, week, month, year"]);
    expect(
      problems({ identifier: "test:price_123", store: "stripe", entitlements: ["pro"] }),
    ).toEqual([]);
  });

  it("refuses one product identifier declared twice", () => {
    const result = validateResources(
      surfaces,
      [],
      [
        { name: "pro", definition: pro },
        { name: "pro-again", definition: { ...pro } },
        { name: "other", definition: { ...pro, identifier: "com.app.other" } },
      ],
    );
    expect(result.products.map((product) => product.name)).toEqual(["other"]);
    expect(result.diagnostics).toEqual([
      'product "com.app.pro.annual" is in products/pro.ts and products/pro-again.ts — declare each product once',
    ]);
  });

  it("allows the same identifier in two different stores", () => {
    const result = validateResources(
      surfaces,
      [],
      [
        { name: "ios", definition: { ...pro, store: "app_store" } },
        { name: "android", definition: { ...pro, store: "play_store" } },
      ],
    );
    expect(result.products.map((product) => product.name)).toEqual(["ios", "android"]);
    expect(result.diagnostics).toEqual([]);
  });
});

describe("campaign platforms", () => {
  const audience = { id: "all", variants: [{ holdout: true as const, percentage: 100 }] };
  const campaign = (id: string, platforms?: ("ios" | "android" | "web")[]) => ({
    id,
    definition: defineCampaign({
      ...(platforms ? { platforms } : {}),
      placements: ["p"],
      audiences: [audience],
    }),
  });

  it("lets disjoint platforms share a placement and flags overlapping ones", () => {
    expect(
      validateResources(surfaces, [campaign("a", ["ios"]), campaign("b", ["android"])], [])
        .diagnostics,
    ).toEqual([]);
    expect(
      validateResources(surfaces, [campaign("a", ["ios"]), campaign("b")], []).diagnostics.join(),
    ).toMatch(/placement "p"/);
  });

  it("rejects an unknown or empty platform list", () => {
    const bad = {
      id: "x",
      definition: { placements: ["p"], audiences: [audience], platforms: [] },
    };
    expect(validateResources(surfaces, [bad], []).diagnostics.join()).toMatch(
      /platforms must list/,
    );
  });
});
