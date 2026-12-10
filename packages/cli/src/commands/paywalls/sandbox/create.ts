import { defineCommand } from "@/program/command";

export const command = defineCommand({
  name: "sandbox create",
  summary: "Branch the project into a sandbox for the current git branch",
  details:
    "The sandbox is a copy of the project's apps, products, entitlements, paywalls and campaigns, isolated from production. It is named after the git branch and recorded in superwall.lock.",
  args: {
    name: { describe: "Sandbox name (default: the current git branch)" },
  },
  flags: {
    dir: { type: "string", value: "path", describe: "Project directory (default: cwd)" },
  },
  examples: [
    ["sandbox create", "Branch the project for the git branch you are on"],
    ["sandbox create onboarding-v2", "Branch the project under a name of your own"],
  ],
  auth: "required",
  json: true,
  prompts: true,
  mcp: false,
  async run(ctx, { args, flags }) {
    const { runSandboxCreate } = await import("@/core/paywalls/sandbox");
    await runSandboxCreate(ctx, { dir: flags.dir, name: args.name });
  },
});
