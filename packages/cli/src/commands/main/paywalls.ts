import { LIST_FLAGS } from "@/core/main/catalog";
import { defineResource } from "@/core/main/define";

export const command = defineResource({
  name: "paywalls",
  summary: "Paywalls in the dashboard",
  operations: [
    { name: "list", summary: "Paywalls of an app", effect: "read", handler: "resource", flags: LIST_FLAGS },
    { name: "get", summary: "One paywall", effect: "read", method: "GET", path: "/v2/paywalls/{id}" },
    { name: "create", summary: "Create a paywall", effect: "write", method: "POST", path: "/v2/paywalls" },
    {
      name: "update",
      summary: "Change a paywall's settings",
      effect: "destructive",
      details:
        "Its name, notes, presentation style, products, feature gating, metadata or self-hosted url. A change to what devices read refreshes app configuration, so it can change the paywall users see without a publish. " +
        "--file takes a paywall written by `paywalls get <paywall> --json`, edited: only the fields that differ are sent, its read-only fields are skipped, and it is refused if the paywall changed after the file was fetched. A flag beside it wins over the file.",
      handler: "paywalls.update",
      method: "PATCH",
      path: "/v2/paywalls/{id}",
      destructive: true,
      flags: [
        ["--file <path>", "A paywall JSON file (from `paywalls get --json`); - reads stdin. Its id names the paywall when you don't"],
        ["--force", "With --file: send it even if the paywall changed after the file was fetched"],
      ],
      mcpOmit: ["file", "force"],
    },
    { name: "duplicate", summary: "Copy a paywall", effect: "write", method: "POST", path: "/v2/paywalls/{id}/duplicate" },
    {
      name: "publish",
      summary: "Publish the latest saved draft of a paywall",
      effect: "destructive",
      details: "Replaces its currently deployed version and refreshes app configuration. This can change the paywall shown to users by campaigns that use it.",
      method: "POST",
      path: "/v2/paywalls/{id}/publish",
      destructive: true,
    },
    {
      name: "archive",
      summary: "Archive it",
      effect: "destructive",
      method: "POST",
      path: "/v2/paywalls/{id}/archive",
      destructive: true,
    },
    { name: "unarchive", summary: "Bring it back", effect: "write", method: "POST", path: "/v2/paywalls/{id}/unarchive" },
    {
      name: "versions",
      summary: "Versions pushed from code",
      effect: "read",
      method: "GET",
      path: "/v2/paywalls/{id}/versions",
      list: true,
    },
  ],
  examples: [
    ["paywalls list --app <app>", "Paywalls of one app"],
    ["paywalls get <paywall>", "One paywall in full"],
    ["paywalls create --app <app> --name Spring", "A new paywall in an app"],
    ["paywalls update <paywall> --presentation-style modal", "Change one setting"],
    ["paywalls get <paywall> --json > paywall.json", "Fetch it to a file to edit"],
    ["paywalls update --file paywall.json", "Send what you changed in the file"],
    ["paywalls publish <paywall>", "Publish its latest saved draft"],
  ],
});
