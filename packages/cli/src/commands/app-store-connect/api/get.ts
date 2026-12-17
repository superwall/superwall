import { app, ascKey, project, team } from "@/program/flags";
import { defineCommand } from "@/program/command";
import { AscTextAnswer, sendAscRequest } from "@/core/app-store-connect/api/request";

export const command = defineCommand({
  name: "asc get",
  summary: "Any App Store Connect GET request, through the signed proxy",
  args: {
    path: { describe: "The App Store Connect path, e.g. /v1/apps", required: true },
  },
  flags: {
    team: { ...team, describe: "Apple team id, when your organization has several" },
    key: ascKey,
    app: { ...app, describe: "Picks the organization: id, name or dashboard link of one of its apps. The organization's key signs the request, not a key saved on the app" },
    project,
  },
  examples: [
    ["asc get /v1/apps", "Your apps at Apple"],
    ["asc get /v1/apps/<asc-app-id>/inAppPurchasesV2", "An app's in-app purchases"],
    ["asc get /v1/inAppPurchaseOfferCodeOneTimeUseCodes/<id>/values", "One-time-use offer codes, as Apple's CSV"],
  ],
  auth: "required",
  json: true,
  prompts: true,
  mcp: "read",
  async run(ctx, { args, flags }) {
    const response = await sendAscRequest(ctx, "get", args.path, { data: [], team: flags.team, key: flags.key, force: false });
    if (response instanceof AscTextAnswer && !ctx.json) return ctx.output.text(response.body);
    ctx.output.data(response);
  },
});
