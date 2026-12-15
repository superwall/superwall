import type { CommandContext } from "@/program/command";
import { platformForIntegration } from "@/core/account/bind";
import { orgForNewProject } from "@/core/account/org";
import { boundOrganization, pickScope, type PickedScope } from "@/core/account/scope";
import { ApiError, type SuperwallApi } from "@/core/api/client";
import { findProject } from "@/core/api/lookup";
import {
  createApplication,
  createCampaign,
  createEntitlement,
  createProduct,
  createProject,
  isAppScoped,
  listResource,
  platformLabel,
  rowName,
  type Application,
  type ProductCreateOpts,
  type ProductStore,
  type ResourceName,
  type Row,
  type SubscriptionPeriod,
} from "@/core/api/resources";
import { field, listField } from "@/core/json";
import { apiCall } from "@/ui/spinner";
import { textOf, type ResourceFlags } from "./input";

export async function create(
  context: CommandContext,
  api: SuperwallApi,
  resource: ResourceName,
  rawValue: unknown,
  value2: unknown,
  flags: ResourceFlags,
): Promise<void> {
  const { ui, json, dryRun } = context;
  const value = textOf(rawValue);
  if (resource === "apps") return createApp(context, api, value, flags.fields);

  if (!value) {
    throw new Error(
      resource === "campaigns"
        ? 'Usage: superwall campaigns create --description "<description>" --placement <placement>'
        : `Usage: superwall ${resource} create --identifier <identifier>`,
    );
  }
  if (resource === "campaigns" && !value2) {
    throw new Error(
      'Usage: superwall campaigns create --description "<description>" --placement <placement>  (campaigns need at least one placement)',
    );
  }

  const scope = await pickScope(
    context,
    api,
    isAppScoped(resource) || (resource === "products" && context.target.app !== undefined),
    { customStores: resource === "products" },
  );
  const grants =
    resource === "products" ? await resolveProductEntitlements(context, api, scope, entitlementValues(flags.fields)) : undefined;
  const paywall = resource === "campaigns" ? textOf(flags.fields.paywall) : undefined;
  if (dryRun) {
    const { projectCount: _projects, appCount: _apps, ...where } = scope;
    const plan = {
      dryRun: true,
      action: "create",
      resource,
      value,
      ...(paywall ? { paywall } : {}),
      scope: grants?.app ? { ...where, applicationId: String(grants.app.id) } : where,
      ...(grants?.ids.length ? { entitlements: grants.ids } : {}),
    };
    if (json) return context.output.data(plan);
    const target = grants?.app
      ? appLabel(grants.app)
      : scope.applicationId
        ? `${scope.appName ?? scope.applicationId} (${platformLabel(scope.appPlatform)})`
        : resource === "entitlements" && scope.boundApplicationId
          ? `${scope.projectName ?? scope.projectId}, app ${scope.boundApplicationId}`
          : (scope.projectName ?? scope.projectId);
    const granting = grants?.ids.length ? ` granting entitlement ${grants.ids.join(", ")}` : "";
    const showing = paywall ? ` showing paywall ${paywall} to 100% of users` : "";
    ui.info(`[dry-run] would create ${resource.replace(/s$/, "")} "${value}" in ${target}${granting}${showing}`);
    return;
  }

  const created = await apiCall(context, `Creating ${resource.replace(/s$/, "")}`, () => {
    return createOne(api, resource, scope, value, value2, flags.fields, grants);
  });
  const warnings = resource === "campaigns" ? describeSilentAudiences(created, String(value2)) : [];
  if (json) return context.output.data(warnings.length ? { ...created, warnings } : created);
  ui.success(`Created ${resource.replace(/s$/, "")} \`${rowName(created)}\` ${created.id ?? ""}`);
  for (const warning of warnings) ui.warn(warning);
}

function describeSilentAudiences(campaign: Row, placement: string): string[] {
  const campaignId = String(campaign.id ?? "<campaign>");
  return listField(campaign, "audiences").flatMap((audience) => {
    const audienceId = String(field(audience, "id") ?? "<audience>");
    const lines: string[] = [];
    if (field(audience, "enabled") === false) {
      lines.push(
        `Audience ${audienceId} is disabled, so placement "${placement}" matches no audience and shows no paywall. ` +
          `Enable it: superwall campaigns audiences update ${campaignId} ${audienceId} --enabled`,
      );
    }
    const shows = listField(audience, "variants").some(
      (variant) => field(variant, "type") === "treatment" && Number(field(variant, "percentage")) > 0,
    );
    if (!shows) {
      lines.push(
        `Audience ${audienceId} has no paywall variant with traffic (all of it goes to the holdout), so placement "${placement}" shows no paywall. ` +
          `Add one: superwall campaigns variants create ${campaignId} ${audienceId} --type treatment --paywall <paywall>`,
      );
    }
    return lines;
  });
}

const APP_PLATFORMS = ["ios", "android", "flutter", "react_native", "web"] as const;

async function createApp(
  context: CommandContext,
  api: SuperwallApi,
  nameArg: string | undefined,
  fields: Record<string, unknown>,
): Promise<void> {
  const { dryRun, json, ui, interactive } = context;
  let name = nameArg;
  let platform = textOf(fields.platform);

  if (interactive && (!name || !platform)) {
    const { scanProject } = await import("@/core/codebase/scan");
    const scan = await scanProject(context.installDir).catch(() => null);
    const detected = scan?.apps[0];
    if (detected && !name && !platform) {
      ui.info(
        `Detected \`${detected.framework.name}\`` +
          (detected.details ? ` · \`${detected.details}\`` : ""),
      );
      const ok = await ui.confirm({
        message: `Create \`${detected.name}\` in Superwall?`,
      });
      if (ok === null) return void ui.warn("Cancelled.");
      if (ok) {
        name = detected.name;
        platform = platformForIntegration(detected.integration);
      }
    }
    if (!name) {
      const answer = await ui.text({
        message: "What's your app called?",
        placeholder: "My App",
        initialValue: detected?.name,
        validate: (v) => (v?.trim() ? undefined : "Required"),
      });
      if (answer === null) return void ui.warn("Cancelled.");
      name = answer.trim();
    }
    if (!platform) {
      const answer = await ui.select({
        message: "Which platform?",
        options: APP_PLATFORMS.map((p) => ({
          value: p,
          label: platformLabel(p),
        })),
        initialValue: detected ? platformForIntegration(detected.integration) : "ios",
      });
      if (answer === null) return void ui.warn("Cancelled.");
      platform = answer;
    }
  }

  if (!name || !platform) {
    throw new Error(
      "Usage: superwall apps create --name <name> --platform <ios|android|flutter|react_native|web> [--bundle-id <id>] [--project <projectId> | --org <orgId>]",
    );
  }

  const bundle = textOf(fields.bundleId);
  const org = textOf(fields.org);
  const target = context.target.project;
  if (org && target) {
    throw new Error("Pass --org or --project, not both: --project adds the app to that project, which already has an organization.");
  }
  if (dryRun) {
    const plan = {
      dryRun: true,
      action: "create",
      resource: "apps",
      name,
      platform,
      project: target ?? null,
      ...(org ? { org } : {}),
    };
    if (json) return context.output.data(plan);
    const where = target ? `project ${target}` : org ? `a new project in organization ${org}` : "a new project";
    ui.info(`[dry-run] would add ${platformLabel(platform)} app "${name}" to ${where}`);
    return;
  }

  let projectId = target;
  if (!projectId) {
    const organizationId = org
      ? await orgForNewProject(api, context.interactive, { org })
      : ((await boundOrganization(context, api)) ??
        (await orgForNewProject(api, context.interactive, { orgFlag: true })));
    const created = await apiCall(context, `Creating project "${name}"`, () => {
      return createProject(api, name, organizationId);
    });
    projectId = String(created.id);
  }
  let project: Row & {
    name?: string;
    applications?: Array<{
      id?: string | number;
      name?: string;
      platform?: string;
      public_api_key?: string;
    }>;
  };
  try {
    const saved = await apiCall(context, `Adding ${platformLabel(platform)} app`, () => {
      return createApplication(api, { projectId }, { name, platform, bundleId: bundle });
    });
    project = saved as typeof project;
  } catch (error) {
    if (
      error instanceof ApiError &&
      /already[_ ]?exists|Duplicate entry|projectId_platform/i.test(error.body ?? "")
    ) {
      throw new Error(
        `Project ${projectId} already has a ${platformLabel(platform)} app - each project allows one app per platform.`,
      );
    }
    throw error;
  }

  const created =
    project.applications?.find((app) => app.name === name && app.platform === platform) ??
    project.applications?.find((app) => app.platform === platform);
  if (json) {
    return context.output.data(
      created?.id === undefined ? project : { ...project, application_id: String(created.id), application: created },
    );
  }
  const only = project.applications?.length === 1 ? project.applications[0] : undefined;
  const publicKey = created?.public_api_key ?? (only?.platform === undefined ? only?.public_api_key : undefined);
  const key = publicKey ? ` · \`pk_…${publicKey.slice(-4)}\`` : "";
  const projectLabel = project.name ? ` in \`${project.name}\`` : "";
  ui.success(`Added \`${platformLabel(platform)}\` app \`${name}\`${projectLabel}${key}`);
}

function createOne(
  api: SuperwallApi,
  resource: ResourceName,
  scope: PickedScope,
  value: string,
  value2: unknown,
  fields: Record<string, unknown>,
  grants: ProductEntitlements | undefined,
): Promise<Row> {
  switch (resource) {
    case "entitlements":
      return createEntitlement(api, scope, value, scope.boundApplicationId);
    case "products": {
      const applicationId = grants?.app ? String(grants.app.id) : scope.applicationId;
      const options = productOptions(fields);
      // A custom store named by --app is only used with `store: custom`; without it the API
      // refuses the store's id as an application that doesn't support products.
      const store = options.store ?? (scope.appPlatform === "custom" ? "custom" : undefined);
      return createProduct(api, scope, value, {
        ...options,
        ...(store ? { store } : {}),
        ...(applicationId ? { applicationId } : {}),
        ...(grants?.ids.length ? { entitlements: grants.ids } : {}),
      });
    }
    case "campaigns": {
      return createCampaign(api, scope, value, String(value2), textOf(fields.paywall));
    }
    default:
      throw new Error(`create is not supported for ${resource} yet.`);
  }
}

/**
 * The API takes a price as a whole number of the currency's smallest unit; `--price` is in major
 * units, so 9.99 USD is 999 and 1200 JPY (no minor unit) is 1200.
 */
export function minorUnits(price: string, currency: string): number {
  const major = Number(price);
  if (price.trim() === "" || !Number.isFinite(major) || major < 0) {
    throw new Error(`--price is an amount in ${currency}, such as 9.99, not "${price}".`);
  }
  let digits: number;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    throw new Error(`--currency is an ISO 4217 code, such as USD, not "${currency}".`);
  }
  const amount = major * 10 ** digits;
  const whole = Math.round(amount);
  if (Math.abs(amount - whole) > 1e-6) {
    throw new Error(`--price ${price} has more decimals than ${currency} allows (${digits}).`);
  }
  return whole;
}

const PRODUCT_STORES: readonly ProductStore[] = ["app_store", "play_store", "custom"];

function productOptions(fields: Record<string, unknown>): ProductCreateOpts {
  const options: ProductCreateOpts = {};
  if (fields.name) options.name = String(fields.name);
  if (fields.store !== undefined) {
    const store = String(fields.store);
    if (!PRODUCT_STORES.includes(store as ProductStore)) {
      throw new Error(`--store is one of ${PRODUCT_STORES.join(", ")}, not "${store}".`);
    }
    options.store = store as ProductStore;
  }
  if (fields.price !== undefined) {
    const currency = String(fields.currency ?? "USD").toUpperCase();
    options.price = { amount: minorUnits(String(fields.price), currency), currency };
  }
  if (fields.period) {
    options.subscription = {
      period: String(fields.period) as SubscriptionPeriod,
      period_count: fields.periodCount !== undefined ? Number(fields.periodCount) : 1,
      ...(fields.trialDays !== undefined ? { trial_period_days: Number(fields.trialDays) } : {}),
    };
  }
  return options;
}

interface ProductEntitlements {
  app?: Application;
  ids: string[];
}

const NATIVE_PLATFORMS = new Set(["ios", "android"]);
const ANY_NATIVE_PLATFORMS = new Set(["stripe", "web", "webapp", "custom"]);

function entitlementValues(fields: Record<string, unknown>): string[] {
  const raw = fields.entitlement;
  const values = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
  return values.map((value) => String(value).trim()).filter(Boolean);
}

function appLabel(app: Application): string {
  return `${app.name ?? app.id} (${platformLabel(app.platform)})`;
}

function grantsFrom(product: Application, entitlementApp: Application | undefined): boolean {
  if (ANY_NATIVE_PLATFORMS.has((product.platform ?? "").toLowerCase())) {
    return NATIVE_PLATFORMS.has((entitlementApp?.platform ?? "").toLowerCase());
  }
  return entitlementApp !== undefined && String(entitlementApp.id) === String(product.id);
}

async function resolveProductEntitlements(
  context: CommandContext,
  api: SuperwallApi,
  scope: PickedScope,
  values: string[],
): Promise<ProductEntitlements> {
  if (values.length === 0) return { ids: [] };
  const project = await findProject(api, scope.projectId);
  const apps = project?.applications ?? [];
  const rows = await apiCall(context, "Loading entitlements", () => listResource(api, "entitlements", scope));
  const projectLabel = scope.projectName ?? `Project ${scope.projectId}`;
  const appOf = (row: Row): Application | undefined => {
    const id = row.application_id;
    if (id === undefined || id === null) return undefined;
    return apps.find((app) => String(app.id) === String(id)) ?? { id: String(id) };
  };
  const describe = (row: Row): string => {
    const app = appOf(row);
    const name = row.identifier ? ` (${String(row.identifier)})` : "";
    return `${String(row.id)}${name} is on ${app ? appLabel(app) : "no app"}`;
  };

  const wanted = values.map((value) => {
    const byId = rows.filter((row) => String(row.id) === value);
    const found = byId.length > 0 ? byId : rows.filter((row) => row.identifier === value);
    const [first] = found;
    if (!first) {
      throw new Error(
        `${projectLabel} has no entitlement "${value}" - create it first: superwall entitlements create --identifier ${value} --app <app>`,
      );
    }
    return { first, found };
  });

  const fits = (app: Application): boolean => wanted.every(({ found }) => found.some((row) => grantsFrom(app, appOf(row))));
  const named = scope.applicationId
    ? (apps.find((app) => String(app.id) === scope.applicationId) ?? {
        id: scope.applicationId,
        name: scope.appName,
        platform: scope.appPlatform,
      })
    : undefined;
  const nativeApps = [
    ...apps.filter((app) => (app.platform ?? "").toLowerCase() === "ios"),
    ...apps.filter((app) => (app.platform ?? "").toLowerCase() === "android"),
  ];
  const product = named ?? nativeApps.find(fits);

  if (!product) {
    const spread = wanted.map(({ found }) => found.map(describe).join(", ")).join("; ");
    throw new Error(
      `No app of ${projectLabel} can grant all of these entitlements: ${spread}. ` +
        "An iOS or Android product grants only its own app's entitlements - pass --app <id>, " +
        "or create the missing ones there: superwall entitlements create --identifier <identifier> --app <id>",
    );
  }

  const ids = wanted.map(({ first, found }) => {
    const granted = found.filter((candidate) => grantsFrom(product, appOf(candidate)));
    const row = granted.find((candidate) => String(appOf(candidate)?.id) === String(product.id)) ?? granted[0];
    if (row) return String(row.id);
    const owner = appOf(first);
    const identifier = String(first.identifier ?? "<identifier>");
    if (ANY_NATIVE_PLATFORMS.has((product.platform ?? "").toLowerCase())) {
      throw new Error(
        `Entitlement ${describe(first)} - ${appLabel(product)} products grant only iOS or Android entitlements: ` +
          `superwall entitlements create --identifier ${identifier} --app <ios or android app>`,
      );
    }
    const move =
      owner && NATIVE_PLATFORMS.has((owner.platform ?? "").toLowerCase())
        ? `pass --app ${String(owner.id)} to create the product there, or `
        : "";
    throw new Error(
      `Entitlement ${describe(first)}, not ${appLabel(product)} - ${move}create it on ${product.name ?? product.id}: ` +
        `superwall entitlements create --identifier ${identifier} --app ${String(product.id)}`,
    );
  });
  return { app: product, ids: [...new Set(ids)] };
}
