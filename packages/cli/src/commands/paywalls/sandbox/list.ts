import { defineCommand } from "@/program/command";

export const command = defineCommand({
  name: "sandbox list",
  summary: "List the project's sandboxes and mark the current git branch's",
  flags: {
    dir: { type: "string", value: "path", describe: "Project directory (default: cwd)" },
  },
  examples: [["sandbox list", "Every sandbox of this project"]],
  auth: "required",
  json: true,
  prompts: false,
  mcp: false,
  async run(ctx, { flags }) {
    const { runSandboxList } = await import("@/core/paywalls/sandbox");
    await runSandboxList(ctx, { dir: flags.dir });
  },
});
