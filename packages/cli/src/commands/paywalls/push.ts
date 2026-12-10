import { defineCommand } from "@/program/command";

export const command = defineCommand({
  name: "push",
  summary: "Build and push your paywalls as immutable versions (production untouched)",
  args: {
    dir: { describe: "Project directory (default: cwd)" },
  },
  flags: {
    id: { type: "list", value: "id", describe: "Limit to these paywalls or funnels by id (repeatable, or comma-separated)" },
    platform: {
      type: "list",
      value: "platform",
      describe: "Limit to these platforms (repeatable, or comma-separated) - ios, android, web",
    },
    rename: {
      type: "list",
      value: "old=new",
      describe:
        "Declare a renamed directory as <old>=<new> (repeatable) - required in CI, where the resolver cannot prompt",
    },
    message: {
      type: "string",
      alias: "m",
      value: "note",
      describe:
        "Publish note recorded in the source commit (only lands when this publish creates a new source commit — unchanged source reuses the existing commit)",
    },
    overwriteSource: {
      type: "boolean",
      describe: "Replace the pushed paywalls' source in the app's repo with yours even though it can't be merged - other paywalls and funnels stay",
    },
    existing: {
      type: "boolean",
      describe: "Only paywalls already on Superwall - skip any not in superwall.lock instead of creating them",
    },
    source: {
      type: "boolean",
      describe: "Push the project source to every app, also those whose paywalls did not change (shared files such as the design system, and removing paywall folders deleted here and dropped from superwall.lock)",
    },
    sandbox: {
      type: "string",
      value: "name",
      describe: "Write to this sandbox from superwall.lock (default: the sandbox named after the current git branch, else production)",
    },
  },
  examples: [
    ["push", "Push every changed paywall and funnel as a new version"],
    ['push --id plus-upgrade -m "New annual price"', "Push one paywall and record why"],
  ],
  auth: "none",
  json: false,
  prompts: true,
  mcp: false,
  async run(ctx, input) {
    const { runPush } = await import("@/core/paywalls/pipeline/push");
    return runPush(ctx, input, false);
  },
});
