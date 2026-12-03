import { app, ascKey, project, team } from "@/program/flags";
import { defineCommand } from "@/program/command";
import { printAscProducts } from "@/core/app-store-connect/store/shortcuts";

export const command = defineCommand({
  name: "asc products",
  summary: "The products of one App Store app: subscriptions and in-app purchases",
  args: {
    id: { describe: "The app's bundle ID or App Store Connect app id", required: true },
  },
  flags: {
    team: { ...team, describe: "Apple team id, when your organization has several" },
    key: ascKey,
    app: { ...app, describe: "Picks the organization: id, name or dashboard link of one of its apps. The organization's key signs the request, not a key saved on the app" },
    project,
  },
  examples: [["asc products com.example.app", "Everything the app sells"]],
  auth: "required",
  json: true,
  prompts: true,
  mcp: "read",
  run(ctx, { args, flags }) {
    return printAscProducts(ctx, args.id, { team: flags.team, key: flags.key });
  },
});
