import * as path from "node:path";
import {
  configFor,
  createTranslator,
  type SuperwallConfig,
  type SuperwallPlatform,
} from "@superwall/runtime";
import type { DefaultLocaleCatalog } from "./messages";
import type { ProductCatalogue } from "./products";

const DAY_MS = 24 * 60 * 60 * 1000;

export type LocalNotificationWire = {
  type: "TRIAL_STARTED";
  title: string;
  subtitle?: string;
  body: string;
  delay: number;
};

export type LocalNotificationsInput = {
  label: string;
  superwallDir: string;
  products: Readonly<Record<string, string>>;
  catalogue: ProductCatalogue | undefined;
  messages: () => Promise<DefaultLocaleCatalog>;
};

export type LocalNotificationsResult = {
  notifications?: LocalNotificationWire[];
  warnings: string[];
};

const trialDaysOf = (variables: Readonly<Record<string, unknown>> | undefined) => {
  const days = variables?.trialPeriodDays;
  return typeof days === "number" && Number.isFinite(days) && days > 0 ? days : undefined;
};

export const localNotificationsOf = async (
  config: SuperwallConfig | undefined,
  platform: SuperwallPlatform | undefined,
  input: LocalNotificationsInput,
): Promise<LocalNotificationsResult> => {
  const reminder = configFor(config, platform)?.notifications?.trialReminder;
  const cleared = input.catalogue === undefined ? {} : { notifications: [] };
  if (typeof reminder === "function")
    return {
      ...cleared,
      warnings: [
        `${input.label}: notifications.trialReminder is a function, so only the paywall page schedules it; SDKs that schedule from the paywall's own local notifications (web checkout, older SDKs) send no reminder. Use the static form to have it written server-side.`,
      ],
    };
  if (input.catalogue === undefined) return { warnings: [] };
  if (reminder === undefined || reminder.enabled === false)
    return { notifications: [], warnings: [] };

  const trials = Object.entries(input.products).flatMap(([reference, identifier]) => {
    const days = trialDaysOf(input.catalogue?.[identifier]);
    return days === undefined ? [] : [{ reference, days }];
  });
  const first = trials[0];
  if (first === undefined)
    return {
      notifications: [],
      warnings: [
        `${input.label}: notifications.trialReminder is set but none of its products has a free trial in the dashboard, so no reminder is written server-side`,
      ],
    };

  const warnings: string[] = [];
  const differing = trials.filter((trial) => trial.days !== first.days);
  if (differing.length > 0)
    warnings.push(
      `${input.label}: products have different trial lengths (${trials.map((trial) => `${trial.reference} ${trial.days}d`).join(", ")}); the server-side trial reminder is timed from \`${first.reference}\`'s ${first.days}-day trial`,
    );

  const before = reminder.beforeTrialEndDays ?? 1;
  const delay = Math.round((first.days - before) * DAY_MS);
  if (!(delay > 0))
    return {
      notifications: [],
      warnings: [
        ...warnings,
        `${input.label}: notifications.trialReminder fires ${before} day(s) before the trial ends, but \`${first.reference}\`'s trial lasts ${first.days} day(s), so no reminder is written server-side`,
      ],
    };

  const loaded = await input.messages();
  if ("unreadable" in loaded)
    return {
      warnings: [
        ...warnings,
        `${input.label}: could not load ${path.relative(input.superwallDir, loaded.unreadable)}, so the trial reminder's copy is unknown and it is not written server-side`,
      ],
    };
  const { t } = createTranslator(
    { defaultLocale: loaded.defaultLocale, messages: { [loaded.defaultLocale]: loaded.catalog } },
    loaded.defaultLocale,
  );

  return {
    notifications: [
      {
        type: "TRIAL_STARTED",
        title: t(reminder.title),
        ...(reminder.subtitle === undefined ? {} : { subtitle: t(reminder.subtitle) }),
        body: t(reminder.body),
        delay,
      },
    ],
    warnings,
  };
};
