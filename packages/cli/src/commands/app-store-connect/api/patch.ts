import { app, ascKey, dryRun, project, team } from "@/program/flags";
import { defineCommand } from "@/program/command";
import { runAscWrite } from "@/core/app-store-connect/api/request";

export const command = defineCommand({
  name: "asc patch",
  summary: "Any App Store Connect PATCH request, its body checked against Apple's schema",
  details: `Each -d names an attribute or a relationship of the body; its type comes from Apple's
schema and its id from the path. A body the schema would refuse is stopped before it is
sent (--force sends it as-is). superwall asc docs <path> patch lists the fields.
A relationship takes an id, or {"type":…,"id":…}; a to-many one a list of them.
included:=[...] and meta:={...} stay at the top level of the body, beside data, for
Apple's inline-created resources: every \${local-id} a relationship names needs its
entry in included, or the body is stopped before it is sent.
A /relationships/ path takes the related ids as -d id=<id>, once per id.

Executes an arbitrary App Store Connect PATCH through the signed proxy, with schema validation unless force is set. It can overwrite attributes, relationships and distribution settings.`,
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
    ["asc patch /v1/apps/<asc-app-id> -d <field>=<value>", "Change one field"],
    ["asc patch /v1/appStoreVersions/<id>/relationships/build -d id=<build-id>", "Point a version at a build"],
  ],
  auth: "required",
  json: true,
  prompts: true,
  mcp: "destructive",
  async run(ctx, { args, flags }) {
    await runAscWrite(ctx, "patch", args.path, { data: flags.d, team: flags.team, key: flags.key, force: flags.force, dryRun: flags.dryRun });
  },
});
