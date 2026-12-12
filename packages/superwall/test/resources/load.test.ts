// @vitest-environment node
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadResources } from "../../src/build";
import { discoverProject } from "../../src/discover";

const roots: string[] = [];

const scaffold = (files: Record<string, string>): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-resources-"));
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
};

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

const paywall = {
  "superwall/paywalls/onboarding/config.ts": "export default {};\n",
  "superwall/paywalls/onboarding/app/index.tsx": "export default () => null;\n",
};

describe("loadResources", () => {
  it("imports campaign and product files and validates them together", async () => {
    const root = scaffold({
      ...paywall,
      "superwall/campaigns/onboarding/campaign.ts": `export default {
        placements: ["onboarding_end"],
        audiences: [{ id: "everyone", variants: [{ paywall: "onboarding", percentage: 100 }] }],
      };\n`,
      "superwall/campaigns/winback/campaign.ts": `export default {
        placements: ["cancel"],
        audiences: [{ id: "everyone", variants: [{ paywall: "missing", percentage: 100 }] }],
      };\n`,
      "superwall/products/pro-annual.ts": `export default {
        identifier: "com.app.pro.annual",
        store: "app_store",
        entitlements: ["pro"],
      };\n`,
    });

    const resources = await loadResources(discoverProject(root));

    expect(resources.campaigns.map((campaign) => campaign.id)).toEqual(["onboarding"]);
    expect(resources.products).toEqual([
      {
        name: "pro-annual",
        definition: { identifier: "com.app.pro.annual", store: "app_store", entitlements: ["pro"] },
      },
    ]);
    expect(resources.diagnostics).toEqual([
      'campaigns/winback/campaign.ts: audience "everyone" variants[0] names paywall "missing", which is not a directory in paywalls/ or funnels/',
    ]);
  });

  it("reports a file that does not load before validating the rest", async () => {
    const root = scaffold({
      ...paywall,
      "superwall/campaigns/broken/campaign.ts": "export const nothing = 1;\n",
      "superwall/products/broken.ts": "throw new Error('no');\n",
    });

    const resources = await loadResources(discoverProject(root));

    expect(resources.campaigns).toEqual([]);
    expect(resources.products).toEqual([]);
    expect(resources.diagnostics).toEqual([
      "campaigns/broken/campaign.ts could not be loaded — check it for errors and that it ends in export default defineCampaign({ … })",
      "products/broken.ts could not be loaded — check it for errors and that it ends in export default defineProduct({ … })",
    ]);
  });
});
