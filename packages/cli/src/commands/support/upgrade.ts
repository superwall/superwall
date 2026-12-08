import { AUTO_UPDATE_TARGET } from "@/environment";
import { defineCommand } from "@/program/command";

export const command = defineCommand({
  name: "upgrade",
  summary: "Update the CLI and its agent skills to the latest version",
  examples: [["upgrade", "Install the latest version with the manager that installed the CLI (bun or npm), then its skills"]],
  auth: "none",
  json: true,
  prompts: true,
  mcp: false,
  async run(ctx) {
    const { runUpgrade } = await import("@/core/support/upgrade");
    return runUpgrade(ctx, AUTO_UPDATE_TARGET());
  },
});
