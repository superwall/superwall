import { defineCommand } from "@/program/command";

export const command = defineCommand({
  name: "import",
  summary: "Write the campaigns and products already on Superwall as files you manage",
  details:
    "Reads the current environment (the git branch's sandbox, else production) and writes campaigns/<id>/campaign.ts and products/<name>.ts, then records them in superwall.lock so push updates them. Files and campaigns already tracked are skipped, never overwritten.",
  args: {
    kind: { describe: "campaign or product (default: both)" },
    id: { describe: "One campaign or product, by its Superwall id or its local name" },
  },
  flags: {
    dir: { type: "string", value: "path", describe: "Project directory (default: cwd)" },
    sandbox: {
      type: "string",
      value: "name",
      describe: "Read this sandbox from superwall.lock (default: the sandbox named after the current git branch, else production)",
    },
  },
  examples: [
    ["import", "Every campaign and product of this environment"],
    ["import campaign 4812", "One campaign, by its id"],
    ["import product pro_999_month", "One product, by its identifier"],
  ],
  auth: "required",
  json: true,
  prompts: false,
  mcp: false,
  async run(ctx, { args, flags }) {
    const { runImport } = await import("@/core/paywalls/import");
    await runImport(ctx, { dir: flags.dir, kind: args.kind, id: args.id, sandbox: flags.sandbox });
  },
});
