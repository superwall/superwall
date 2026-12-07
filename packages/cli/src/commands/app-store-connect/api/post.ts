import { app, ascKey, dryRun, project, team } from "@/program/flags";
import { defineCommand } from "@/program/command";
import { runAscWrite } from "@/core/app-store-connect/api/request";

export const command = defineCommand({
  name: "asc post",
  summary: "Any App Store Connect POST request, its body checked against Apple's schema",
  details: `Each -d names an attribute or a relationship of the body; its type comes from Apple's
schema. A body the schema would refuse is stopped before it is sent (--force sends it
as-is). superwall asc docs <path> post lists the fields.
A relationship takes an id, or {"type":…,"id":…}; a to-many one a list of them.
included:=[...] and meta:={...} stay at the top level of the body, beside data, for
Apple's inline-created resources: every \${local-id} a relationship names needs its
entry in included, or the body is stopped before it is sent.
A /relationships/ path takes the related ids as -d id=<id>, once per id.

Executes an arbitrary App Store Connect POST through the signed proxy, with schema validation unless force is set. It can submit reviews, release versions or replace price schedules; repeating a call may repeat its effects.`,
  args: {
    path: { describe: "The App Store Connect path, e.g. /v1/apps", required: true },
  },
  flags: {
    d: {
      type: "list",
      value: "key=value",
      describe: "Request param, Stripe-style: -d key=value (string) or key:=value (number/bool/json); nesting via key[sub]",
    },
    force: { type: "boolean", describe: "Send the body as-is, without checking it against Apple's schema" },
    dryRun: { ...dryRun, describe: "Print the request it would send, its body checked; send nothing" },
    team: { ...team, describe: "Apple team id, when your organization has several" },
    key: ascKey,
    app: { ...app, describe: "Picks the organization: id, name or dashboard link of one of its apps. The organization's key signs the request, not a key saved on the app" },
    project,
  },
  examples: [
    ["asc post /v1/subscriptionGroups -d referenceName=Pro -d app=<asc-app-id>", "Create a subscription group"],
    [
      `asc post /v1/appCustomProductPages -d name=Spring -d app=<asc-app-id> -d 'appCustomProductPageVersions:=["\${v1}"]' -d 'included:=[{"type":"appCustomProductPageVersions","id":"\${v1}"}]'`,
      "Create a custom product page with an inline-created version",
    ],
    [
      `asc post /v1/subscriptionOfferCodes -d name=Winback -d 'customerEligibilities:=["EXPIRED"]' -d offerEligibility=STACK_WITH_INTRO_OFFERS -d duration=ONE_MONTH -d offerMode=PAY_AS_YOU_GO -d numberOfPeriods:=1 -d subscription=<subscription-id> -d 'prices:=["\${p1}"]' -d 'included:=[{"type":"subscriptionOfferCodePrices","id":"\${p1}","relationships":{"territory":{"data":{"type":"territories","id":"USA"}},"subscriptionPricePoint":{"data":{"type":"subscriptionPricePoints","id":"<price-point-id>"}}}}]'`,
      "Create a subscription offer code with an inline-created price",
    ],
    ["asc post /v1/betaGroups/<id>/relationships/builds -d id=<build-id>", "Add a build to a beta group"],
  ],
  auth: "required",
  json: true,
  prompts: true,
  mcp: "destructive",
  async run(ctx, { args, flags }) {
    await runAscWrite(ctx, "post", args.path, { data: flags.d, team: flags.team, key: flags.key, force: flags.force, dryRun: flags.dryRun });
  },
});
