import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverProject } from "../../src/discover";

const roots: string[] = [];

const scaffold = (files: string[], dirs: string[] = []): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-discover-resources-"));
  roots.push(root);
  for (const file of files) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "export default {}\n");
  }
  for (const dir of dirs) fs.mkdirSync(path.join(root, dir), { recursive: true });
  return root;
};

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("discoverProject campaigns and products", () => {
  it("finds each campaigns/<id>/campaign.ts and products/<name>.ts", () => {
    const root = scaffold([
      "superwall/campaigns/onboarding/campaign.ts",
      "superwall/campaigns/onboarding/scenarios.ts",
      "superwall/campaigns/winback/campaign.ts",
      "superwall/products/pro-annual.ts",
      "superwall/products/pro-monthly.ts",
      "superwall/products/.DS_Store",
    ]);
    const dir = path.join(root, "superwall");

    const project = discoverProject(root);

    expect(project.diagnostics).toEqual([]);
    expect(project.campaigns).toEqual([
      {
        id: "onboarding",
        dir: path.join(dir, "campaigns/onboarding"),
        file: path.join(dir, "campaigns/onboarding/campaign.ts"),
      },
      {
        id: "winback",
        dir: path.join(dir, "campaigns/winback"),
        file: path.join(dir, "campaigns/winback/campaign.ts"),
      },
    ]);
    expect(project.products).toEqual([
      { name: "pro-annual", file: path.join(dir, "products/pro-annual.ts") },
      { name: "pro-monthly", file: path.join(dir, "products/pro-monthly.ts") },
    ]);
  });

  it("has none without the directories", () => {
    const project = discoverProject(scaffold(["superwall/package.json"]));
    expect(project.campaigns).toEqual([]);
    expect(project.products).toEqual([]);
  });

  it("reports directories and files that are not campaigns or products", () => {
    const root = scaffold(
      [
        "superwall/campaigns/Onboarding/campaign.ts",
        "superwall/campaigns/my_campaign!/campaign.ts",
        "superwall/products/ProAnnual.ts",
        "superwall/products/notes.md",
        "superwall/products/types.d.ts",
        "superwall/products/nested/pro.ts",
      ],
      ["superwall/campaigns/empty"],
    );

    const project = discoverProject(root);

    expect(project.campaigns).toEqual([]);
    expect(project.products).toEqual([]);
    expect(project.diagnostics).toEqual([
      "campaigns/Onboarding: IDs must be lowercase kebab-case (a-z, 0-9 and -, starting with a letter or digit) — rename it to campaigns/onboarding",
      "campaigns/empty has no campaign.ts — every campaign needs one (defineCampaign)",
      "campaigns/my_campaign!: IDs must be lowercase kebab-case (a-z, 0-9 and -, starting with a letter or digit) — rename it to campaigns/my-campaign",
      "products/ProAnnual.ts: IDs must be lowercase kebab-case (a-z, 0-9 and -, starting with a letter or digit) — rename it to products/pro-annual.ts",
      "products/: nested/, notes.md, types.d.ts are not a product, so they were skipped — each product is one file, products/<name>.ts (defineProduct)",
    ]);
  });

  it("reports a single stray product file in the singular", () => {
    const project = discoverProject(scaffold(["superwall/products/readme.md"]));
    expect(project.diagnostics).toEqual([
      "products/: readme.md is not a product, so it was skipped — each product is one file, products/<name>.ts (defineProduct)",
    ]);
  });
});
