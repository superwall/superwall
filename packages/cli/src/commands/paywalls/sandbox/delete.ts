import { yes } from "@/program/flags";
import { defineCommand } from "@/program/command";

export const command = defineCommand({
  name: "sandbox delete",
  summary: "Delete a sandbox and drop every change made in it",
  args: {
    name: { describe: "Sandbox name (default: the current git branch)" },
  },
  flags: {
    dir: { type: "string", value: "path", describe: "Project directory (default: cwd)" },
    yes,
  },
  examples: [
    ["sandbox delete", "Delete the current git branch's sandbox"],
    ["sandbox delete onboarding-v2 --yes", "Delete a sandbox without asking"],
  ],
  auth: "required",
  json: true,
  prompts: true,
  mcp: false,
  async run(ctx, { args, flags }) {
    const { runSandboxDelete } = await import("@/core/paywalls/sandbox");
    await runSandboxDelete(ctx, { dir: flags.dir, name: args.name, yes: flags.yes });
  },
});
