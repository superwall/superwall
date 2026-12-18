// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  configFor,
  createTranslator,
  type SuperwallConfig,
  type SuperwallMessages,
  type SuperwallTrialReminderConfig,
} from "@superwall/runtime";
import { trialReminderFor } from "../../../runtime/src/session/reminders";
import type { LocaleCatalogs } from "../../src/build/messages";
import { localNotificationsOf, type LocalNotificationsInput } from "../../src/build/notifications";

const DAY_MS = 86_400_000;

const input = (overrides: Partial<LocalNotificationsInput> = {}): LocalNotificationsInput => ({
  label: "paywalls/sale",
  superwallDir: "/project/superwall",
  products: { monthly: "pro_month", annual: "pro_year" },
  catalogue: { pro_month: { trialPeriodDays: 7 }, pro_year: { trialPeriodDays: 7 } },
  messages: async () => ({
    defaultLocale: "en",
    messages: { en: { notifications: { title: "Trial ends soon", body: "Keep Pro." } } },
  }),
  ...overrides,
});

const unreadable = async (): Promise<LocaleCatalogs> => ({
  unreadable: "/project/superwall/messages/en.ts",
});

const withReminder = (trialReminder: SuperwallTrialReminderConfig): SuperwallConfig => ({
  notifications: { trialReminder },
});

const translatedMessages = async (): Promise<LocaleCatalogs> => ({
  defaultLocale: "en",
  messages: {
    en: { notifications: { title: "Trial ends soon", body: "Keep Pro." } },
    de: { notifications: { title: "Testphase endet bald" } },
    fr: {},
  },
});
const otherLocaleMessages = async (): Promise<LocaleCatalogs> => ({
  defaultLocale: "en",
  messages: { en: {}, de: { cta: "Weiter" } },
});

describe("localNotificationsOf", () => {
  it("writes a static reminder with its copy resolved in the default locale", async () => {
    const config = withReminder({
      title: "notifications.title",
      subtitle: "Literal subtitle",
      body: "notifications.body",
      beforeTrialEndDays: 2,
    });
    expect(await localNotificationsOf(config, "ios", input())).toEqual({
      notifications: [
        {
          type: "TRIAL_STARTED",
          title: "Trial ends soon",
          subtitle: "Literal subtitle",
          body: "Keep Pro.",
          delay: 5 * DAY_MS,
        },
      ],
      warnings: [],
    });
  });

  it("fires one day before the trial ends by default and leaves subtitle out when unset", async () => {
    const result = await localNotificationsOf(
      withReminder({ title: "T", body: "B" }),
      "ios",
      input(),
    );
    expect(result.notifications).toEqual([
      { type: "TRIAL_STARTED", title: "T", body: "B", delay: 6 * DAY_MS },
    ]);
  });

  it("uses the platform's own reminder", async () => {
    const config: SuperwallConfig = {
      notifications: { ios: { trialReminder: { title: "iOS", body: "B" } }, android: {} },
    };
    expect((await localNotificationsOf(config, "ios", input())).notifications?.[0]?.title).toBe(
      "iOS",
    );
    expect(await localNotificationsOf(config, "android", input())).toEqual({
      notifications: [],
      warnings: [],
    });
  });

  it("clears the server-side reminder when there is none or it is disabled", async () => {
    expect(await localNotificationsOf(undefined, "ios", input())).toEqual({
      notifications: [],
      warnings: [],
    });
    expect(
      await localNotificationsOf(
        withReminder({ title: "T", body: "B", enabled: false }),
        "ios",
        input(),
      ),
    ).toEqual({ notifications: [], warnings: [] });
  });

  it("keeps a function reminder page-only and says so", async () => {
    const result = await localNotificationsOf(
      withReminder(() => null),
      "ios",
      input(),
    );
    expect(result.notifications).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringMatching(/^paywalls\/sale: notifications\.trialReminder is a function/),
    ]);
  });

  it("leaves the field out of a build without a catalogue, whatever the reminder", async () => {
    expect(
      await localNotificationsOf(undefined, undefined, input({ catalogue: undefined })),
    ).toEqual({ warnings: [] });
    const fn = await localNotificationsOf(
      withReminder(() => null),
      undefined,
      input({ catalogue: undefined }),
    );
    expect(fn.notifications).toBeUndefined();
    expect(fn.warnings).toHaveLength(1);
  });

  it("leaves the field out when there is no catalogue to time it from", async () => {
    const messages = vi.fn();
    expect(
      await localNotificationsOf(
        withReminder({ title: "T", body: "B" }),
        undefined,
        input({ catalogue: undefined, messages }),
      ),
    ).toEqual({ warnings: [] });
    expect(messages).not.toHaveBeenCalled();
  });

  it("writes nothing and warns when no product has a trial", async () => {
    const result = await localNotificationsOf(
      withReminder({ title: "T", body: "B" }),
      "ios",
      input({ catalogue: { pro_month: {}, pro_year: { trialPeriodDays: 0 } } }),
    );
    expect(result).toEqual({
      notifications: [],
      warnings: [
        "paywalls/sale: notifications.trialReminder is set but none of its products has a free trial in the dashboard, so no reminder is written server-side",
      ],
    });
  });

  it("times it from the one trial length its products share, ignoring products without a trial", async () => {
    const result = await localNotificationsOf(
      withReminder({ title: "T", body: "B" }),
      "ios",
      input({
        products: { weekly: "pro_week", monthly: "pro_month", annual: "pro_year" },
        catalogue: {
          pro_week: {},
          pro_month: { trialPeriodDays: 3 },
          pro_year: { trialPeriodDays: 3 },
        },
      }),
    );
    expect(result).toEqual({
      notifications: [{ type: "TRIAL_STARTED", title: "T", body: "B", delay: 2 * DAY_MS }],
      warnings: [],
    });
  });

  it("leaves it to the page when products have different trial lengths", async () => {
    const result = await localNotificationsOf(
      withReminder({ title: "T", body: "B" }),
      "ios",
      input({
        catalogue: { pro_month: { trialPeriodDays: 3 }, pro_year: { trialPeriodDays: 14 } },
      }),
    );
    expect(result).toEqual({
      notifications: [],
      warnings: [
        "paywalls/sale: notifications.trialReminder is not written server-side because its products have different trial lengths (monthly 3d, annual 14d). SuperwallKit keeps whichever trial reminder it schedules first, so a single server-side copy would replace the page's; only the paywall page schedules it.",
      ],
    });
  });

  it("leaves it to the page when the trial is a calendar month or year", async () => {
    const result = await localNotificationsOf(
      withReminder({ title: "T", body: "B" }),
      "ios",
      input({
        catalogue: { pro_month: { trialPeriodDays: 30 }, pro_year: { trialPeriodDays: 30 } },
      }),
    );
    expect(result.notifications).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringContaining("`monthly`'s 30-day trial is a calendar period whose length varies"),
    ]);
    const fourWeeks = await localNotificationsOf(
      withReminder({ title: "T", body: "B" }),
      "ios",
      input({
        catalogue: { pro_month: { trialPeriodDays: 28 }, pro_year: { trialPeriodDays: 28 } },
      }),
    );
    expect(fourWeeks.notifications?.[0]?.delay).toBe(27 * DAY_MS);
  });

  it("leaves it to the page when its copy is translated", async () => {
    const result = await localNotificationsOf(
      withReminder({ title: "notifications.title", body: "notifications.body" }),
      "ios",
      input({ messages: translatedMessages }),
    );
    expect(result).toEqual({
      notifications: [],
      warnings: [
        "paywalls/sale: notifications.trialReminder is not written server-side because its copy is translated (de). SuperwallKit keeps whichever trial reminder it schedules first, so a single server-side copy would replace the page's; only the paywall page schedules it.",
      ],
    });
  });

  it("writes literal copy even when the paywall ships other locales", async () => {
    const result = await localNotificationsOf(
      withReminder({ title: "Trial ends soon", body: "Keep Pro." }),
      "ios",
      input({ messages: otherLocaleMessages }),
    );
    expect(result.notifications).toEqual([
      { type: "TRIAL_STARTED", title: "Trial ends soon", body: "Keep Pro.", delay: 6 * DAY_MS },
    ]);
  });

  it("writes nothing and warns when the reminder would fire at or before the trial starts", async () => {
    const result = await localNotificationsOf(
      withReminder({ title: "T", body: "B", beforeTrialEndDays: 7 }),
      "ios",
      input(),
    );
    expect(result).toEqual({
      notifications: [],
      warnings: [
        "paywalls/sale: notifications.trialReminder fires 7 day(s) before the trial ends, but `monthly`'s trial lasts 7 day(s), so no reminder is written server-side",
      ],
    });
  });

  it("leaves the field out and says why when the default-locale messages cannot be read", async () => {
    expect(
      await localNotificationsOf(
        withReminder({ title: "T", body: "B" }),
        "ios",
        input({ messages: unreadable }),
      ),
    ).toEqual({
      warnings: [
        "paywalls/sale: could not load messages/en.ts, so the trial reminder's copy is unknown and it is not written server-side",
      ],
    });
  });

  describe("never replaces the page's reminder with a different one", () => {
    afterEach(() => vi.useRealTimers());

    const NOW = Date.parse("2026-12-18T00:00:00Z");

    const pageReminder = (
      config: SuperwallConfig,
      catalogs: Record<string, SuperwallMessages>,
      locale: string,
      days: number,
    ) => {
      const { t } = createTranslator({ defaultLocale: "en", messages: catalogs }, locale);
      const scheduled = trialReminderFor(
        configFor(config, "ios"),
        { event_name: "freeTrial_start", trial_end_date: NOW + days * DAY_MS },
        { products: [], t, locale, paywallIdentifier: "sale" },
      );
      if (scheduled === undefined) return undefined;
      return {
        type: scheduled.type,
        title: scheduled.title,
        ...(scheduled.subtitle === undefined ? {} : { subtitle: scheduled.subtitle }),
        body: scheduled.body,
        delay: scheduled.delay,
      };
    };

    const cases: {
      name: string;
      reminder: SuperwallTrialReminderConfig;
      catalogs: Record<string, SuperwallMessages>;
      trials: Record<string, number>;
    }[] = [
      {
        name: "one locale, one trial length",
        reminder: {
          title: "notifications.title",
          subtitle: "S",
          body: "notifications.body",
          beforeTrialEndDays: 2,
        },
        catalogs: { en: { notifications: { title: "Trial ends soon", body: "Keep Pro." } } },
        trials: { pro_month: 7, pro_year: 7 },
      },
      {
        name: "translated copy",
        reminder: { title: "notifications.title", body: "notifications.body" },
        catalogs: {
          en: { notifications: { title: "Trial ends soon", body: "Keep Pro." } },
          de: { notifications: { title: "Testphase endet bald", body: "Bleib bei Pro." } },
        },
        trials: { pro_month: 7, pro_year: 7 },
      },
      {
        name: "per-product trial lengths",
        reminder: { title: "T", body: "B" },
        catalogs: { en: {} },
        trials: { pro_month: 3, pro_year: 14 },
      },
    ];

    it.each(cases)("$name", async ({ reminder, catalogs, trials }) => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
      const config = withReminder(reminder);
      const result = await localNotificationsOf(
        config,
        "ios",
        input({
          catalogue: Object.fromEntries(
            Object.entries(trials).map(([id, days]) => [id, { trialPeriodDays: days }]),
          ),
          messages: async () => ({ defaultLocale: "en", messages: catalogs }),
        }),
      );
      const server = result.notifications?.[0];
      const page = Object.keys(catalogs).flatMap((locale) =>
        Object.values(trials).map((days) => pageReminder(config, catalogs, locale, days)),
      );
      if (server === undefined) {
        expect(result.notifications).toEqual([]);
        expect(new Set(page.map((entry) => JSON.stringify(entry))).size).toBeGreaterThan(1);
      } else {
        for (const entry of page) expect(entry).toEqual(server);
      }
    });
  });
});
