import { app, ascKey, dryRun, project, team } from "@/program/flags";
import { defineCommand } from "@/program/command";
import { runAscSubmit } from "@/core/app-store-connect/resources/submit";

export const command = defineCommand({
  name: "asc submit",
  summary: "Submit subscriptions, groups and in-app purchases for App Review",
  details: `Adds the latest version of each to the app's open review submission, or a new one,
then submits it. Apple reviews a first subscription or in-app purchase together with
an app version. A subscription whose group has no approved version brings the group's
latest version along. Run it again after a failed submit: items already in the open
submission are kept.

Starts Apple review for products/groups and submits the review submission. This is an outbound workflow transition, not only creation of a local draft.`,
  flags: {
    ascApp: { type: "string", value: "id|bundle id", describe: "The App Store app", mcp: "required" },
    subscription: { type: "list", value: "id", describe: "A subscription to submit (repeatable)" },
    group: { type: "list", value: "id", describe: "A subscription group to submit (repeatable)" },
    iap: { type: "list", value: "id", describe: "An in-app purchase to submit (repeatable)" },
    team: { ...team, describe: "Apple team id, when your organization has several" },
    key: ascKey,
    app: { ...app, describe: "Picks the organization: id, name or dashboard link of one of its apps. The organization's key signs the request, not a key saved on the app" },
    project,
    dryRun: { ...dryRun, describe: "Print every request it would send; send no change" },
  },
  examples: [["asc submit --asc-app com.example.app --group <id> --subscription <id>", "Submit a group and its subscription"]],
  auth: "required",
  json: true,
  prompts: true,
  mcp: "destructive",
  run(ctx, { flags }) {
    return runAscSubmit(ctx, { ascApp: flags.ascApp, subscription: flags.subscription, group: flags.group, iap: flags.iap, team: flags.team, key: flags.key });
  },
});
