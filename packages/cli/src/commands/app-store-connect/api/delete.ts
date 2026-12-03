import { app, ascKey, dryRun, project, team } from "@/program/flags";
import { defineCommand } from "@/program/command";
import { runAscWrite } from "@/core/app-store-connect/api/request";

export const command = defineCommand({
  name: "asc delete",
  summary: "Any App Store Connect DELETE request, through the signed proxy",
  details: `A /relationships/ path takes the ids to remove as -d id=<id>, once per id; the body
is built and checked against Apple's schema (--force sends it as-is). superwall asc docs
<path> delete shows the body.

Executes an arbitrary App Store Connect DELETE through the signed proxy. It removes resources or relationships and cannot be undone.`,
  args: {
    path: { describe: "The App Store Connect path, e.g. /v1/apps", required: true },
  },
  flags: {
    d: {
      type: "list",
      value: "key=value",
      describe: "Request param for a /relationships/ path: -d id=<id>, once per id",
    },
    force: { type: "boolean", describe: "Send the body as-is, without checking it against Apple's schema" },
    dryRun: { ...dryRun, describe: "Print the request it would send, its body checked; send nothing" },
    team: { ...team, describe: "Apple team id, when your organization has several" },
    key: ascKey,
    app: { ...app, describe: "Picks the organization: id, name or dashboard link of one of its apps. The organization's key signs the request, not a key saved on the app" },
    project,
  },
  examples: [
    ["asc delete /v1/subscriptionGroups/<id>", "Delete a subscription group"],
    ["asc delete /v1/betaGroups/<id>/relationships/builds -d id=<build-id>", "Remove a build from a beta group"],
  ],
  auth: "required",
  json: true,
  prompts: true,
  mcp: "destructive",
  async run(ctx, { args, flags }) {
    await runAscWrite(ctx, "delete", args.path, { data: flags.d, team: flags.team, key: flags.key, force: flags.force, dryRun: flags.dryRun });
  },
});
