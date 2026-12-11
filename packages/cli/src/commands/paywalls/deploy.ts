import { dryRun, yes } from "@/program/flags";
import { defineCommand } from "@/program/command";

export const command = defineCommand({
  name: "deploy",
  summary: "Merge the git branch's sandbox into production",
  details:
    "Shows what the sandbox changes in production, by kind, and refuses when production changed in the same place. Then asks, merges it with the current revision recorded, and moves superwall.lock's ids to production's. Changes made in the sandbox's dashboard deploy too, not only pushed files.",
  flags: {
    dir: { type: "string", value: "path", describe: "Project directory (default: cwd)" },
    sandbox: {
      type: "string",
      value: "name",
      describe: "Deploy this sandbox from superwall.lock (default: the one named after the current git branch)",
    },
    message: { type: "string", alias: "m", value: "note", describe: "Why, recorded with the deploy" },
    dryRun,
    yes,
  },
  examples: [
    ["deploy --dry-run", "What the sandbox changes in production; nothing is written"],
    ["deploy", "Show the changes, ask, then merge into production"],
    ["deploy --yes --json", "Merge without asking, for CI"],
  ],
  auth: "required",
  json: true,
  prompts: true,
  mcp: false,
  async run(ctx, { flags }) {
    const { runDeploy } = await import("@/core/paywalls/deploy");
    await runDeploy(ctx, {
      dir: flags.dir,
      sandbox: flags.sandbox,
      message: flags.message,
      dryRun: flags.dryRun,
      yes: flags.yes,
    });
  },
});
