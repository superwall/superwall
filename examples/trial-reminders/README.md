# trial-reminders

Remind them before the trial ends.

```bash
superwall create --example trial-reminders
superwall dev
```

## Products

The identifiers in `config.ts` are placeholders. Point them at products that
exist in your Superwall dashboard — that is the only place product data comes
from, so until they match, the studio says which are missing, every price
renders undefined, and publishing stays disabled.

## What this shows

```ts
definePaywall({
  notifications: {
    trialReminder: { title: "…", body: "…", beforeTrialEndDays: 1 },
  },
});
```

**Scheduled by the SDK when the trial starts**, not by the paywall. It fires
long after this page has gone.

**Written to the paywall on push** — `superwall push` also sends the static
reminder as the paywall's `local_notifications`, so the SDK schedules it even
when this page never hears the trial start, such as a web-checkout trial or an
SDK without the page bridge. It does so only when that copy is exactly what the
page would schedule: the same text in every locale and one trial length across
the products. The SDK keeps whichever reminder it schedules first, so
otherwise push sends none, the page alone schedules it and the build warns.

**Or compute it** — `trialReminder` also takes a function, given the trial end
date, the product and `t()` for the active locale. A function runs only on the
page, so push sends no server-side reminder for it and the build warns.

## Next

- [`web-funnel`](../web-funnel) — the same purchase, taken on the web
- [`localization`](../localization) — the `t()` the reminder is written against
