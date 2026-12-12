export interface SuperwallPaywalls {}

/**
 * A paywall or funnel directory of this project. Once `superwall dev` or
 * `superwall build` has written `superwall.d.ts`, only the project's own
 * directories type-check.
 */
export type PaywallId = keyof SuperwallPaywalls extends never
  ? string
  : Extract<keyof SuperwallPaywalls, string>;

export type RuleCallingObject = "device" | "user" | "params" | "computed";

export type RuleComputedFunctionName =
  | "minutesSince"
  | "hoursSince"
  | "daysSince"
  | "placementsInHour"
  | "placementsInDay"
  | "placementsInWeek"
  | "placementsInMonth"
  | "placementsSinceInstall";

export type RuleComparisonOperator =
  | "eq"
  | "neq"
  | "c"
  | "nc"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "t"
  | "f"
  | "null"
  | "nnull";

export type RuleComputedFunction = {
  type: "computed_function";
  caller: RuleCallingObject;
  name: RuleComputedFunctionName;
  args: string;
};

export type RuleProperty = { type: "property"; value: string };

export type RuleLiteral = { type: "number" | "string" | "boolean"; value: string };

export type RuleConditionLeaf = {
  type: "condition";
  lhs: RuleComputedFunction | RuleProperty;
  operator: RuleComparisonOperator;
  rhs: RuleLiteral | RuleComputedFunction | RuleProperty;
};

export type RuleConditionGroup = {
  type: "group";
  operator: "and" | "or";
  conditions: readonly RuleCondition[];
};

export type RuleCondition = RuleConditionLeaf | RuleConditionGroup;

export type RuleEntitlementStatus =
  | "active"
  | "inactive"
  | "will_not_renew"
  | "in_trial"
  | "expired"
  | "in_billing_retry";

export type RuleEntitlementCondition = {
  type: "entitlement_condition";
  identifier: string;
  status: RuleEntitlementStatus;
};

export type RuleEntitlements = {
  type: "entitlement";
  rule:
    | { type: "no_active_entitlements" }
    | { type: "always_true" }
    | { type: "entitlement_conditions"; conditions: readonly RuleEntitlementCondition[] }
    | { type: "any_will_not_renew" }
    | { type: "any_in_trial" }
    | { type: "any_expired_no_active" }
    | { type: "any_active_subs_auto_renew_disabled" }
    | { type: "any_in_billing_retry" };
};

/**
 * Who an audience targets, in the shape of the dashboard's rule editor and
 * the API's `rule_conditions`. An empty `conditions` list matches every user.
 */
export type RuleConditions = {
  operator: "and" | "or";
  conditions: readonly RuleCondition[];
  /** An entitlement gate applied alongside the conditions. Default: none. */
  entitlements?: RuleEntitlements;
};

/** A placement that triggers this campaign, by the event name the app registers. */
export type CampaignPlacement =
  | string
  | {
      event: string;
      /** Whether the placement triggers the campaign. Default: `true`. */
      enabled?: boolean;
    };

/**
 * One way an audience is split. Every variant of an audience together comes
 * to 100%.
 */
export type CampaignVariant =
  | {
      /** The paywall or funnel directory shown to users in this variant. */
      paywall: PaywallId;
      /** The share of the audience, a whole number from 0 to 100. */
      percentage: number;
    }
  | {
      /** Users in a holdout are shown no paywall. */
      holdout: true;
      /** The share of the audience, a whole number from 0 to 100. */
      percentage: number;
    };

export type CampaignAudience = {
  /**
   * Identifies the audience across edits, so changing its rule or variants
   * updates it instead of replacing it. Lowercase kebab-case, unique in the
   * campaign.
   */
  id: string;
  /** What the audience is called on Superwall; `""` leaves it unnamed. Default: the id, title-cased. */
  name?: string;
  /** Whether the audience is matched. Default: `true`. */
  enabled?: boolean;
  /** Who the audience targets. Default: every user. */
  rule?: RuleConditions;
  /** How variants are allocated. Default: `"none"`, a fixed split. */
  optimization?: "none" | "ucb1_bandit";
  /** How many times a user is shown this audience's paywall, ever. Default: no limit. */
  frequencyLimit?: number;
  variants: readonly CampaignVariant[];
};

export type CampaignDefinition = {
  /** What the campaign is called on Superwall. Default: the directory name, title-cased. */
  name?: string;
  /** Internal notes shown with the campaign on Superwall. Default: none. */
  notes?: string;
  /**
   * The platforms this campaign serves. Default: all of them. Two campaigns may
   * share a placement when their platforms do not overlap.
   */
  platforms?: readonly ("ios" | "android" | "web")[];
  placements: readonly CampaignPlacement[];
  /**
   * The audiences, in the order they are matched: a user gets the first one
   * whose rule matches.
   */
  audiences: readonly CampaignAudience[];
};

export const defineCampaign = <TDefinition extends CampaignDefinition>(
  definition: TDefinition,
): TDefinition => definition;
