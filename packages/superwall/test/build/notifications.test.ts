// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { SuperwallConfig, SuperwallTrialReminderConfig } from "@superwall/runtime";
import type { DefaultLocaleCatalog } from "../../src/build/messages";
import { localNotificationsOf, type LocalNotificationsInput } from "../../src/build/notifications";

const DAY_MS = 86_400_000;

const input = (overrides: Partial<LocalNotificationsInput> = {}): LocalNotificationsInput => ({
  label: "paywalls/sale",
  superwallDir: "/project/superwall",
  products: { monthly: "pro_month", annual: "pro_year" },
  catalogue: { pro_month: { trialPeriodDays: 7 }, pro_year: { trialPeriodDays: 7 } },
  messages: async () => ({
    defaultLocale: "en",
    catalog: { notifications: { title: "Trial ends soon", body: "Keep Pro." } },
  }),
  ...overrides,
});

const unreadable = async (): Promise<DefaultLocaleCatalog> => ({
  unreadable: "/project/superwall/messages/en.ts",
});

const withReminder = (trialReminder: SuperwallTrialReminderConfig): SuperwallConfig => ({
  notifications: { trialReminder },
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

  it("times it from the first product with a trial and warns when lengths differ", async () => {
    const result = await localNotificationsOf(
      withReminder({ title: "T", body: "B" }),
      "ios",
      input({
        products: { weekly: "pro_week", monthly: "pro_month", annual: "pro_year" },
        catalogue: {
          pro_week: {},
          pro_month: { trialPeriodDays: 3 },
          pro_year: { trialPeriodDays: 14 },
        },
      }),
    );
    expect(result.notifications?.[0]?.delay).toBe(2 * DAY_MS);
    expect(result.warnings).toEqual([
      "paywalls/sale: products have different trial lengths (monthly 3d, annual 14d); the server-side trial reminder is timed from `monthly`'s 3-day trial",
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
});
