// @vitest-environment node
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { loadResources } from "../../src/build";
import { discoverProject } from "../../src/discover";

const example = path.resolve(__dirname, "../../../../examples/setup-as-code");

describe("examples/setup-as-code", () => {
  it("declares two products and a campaign that validate cleanly", async () => {
    const project = discoverProject(example);
    expect(project.diagnostics).toEqual([]);
    expect(project.campaigns.map((campaign) => campaign.id)).toEqual(["onboarding"]);
    expect(project.products.map((product) => product.name).sort()).toEqual([
      "pro-monthly",
      "pro-monthly-discount",
    ]);

    const checked = await loadResources(project);
    expect(checked.diagnostics).toEqual([]);
    expect(checked.campaigns).toHaveLength(1);
    expect(checked.campaigns[0]?.definition.audiences.map((audience) => audience.id)).toEqual([
      "subscribers",
      "everyone-else",
    ]);
    expect(checked.products).toHaveLength(2);
  });
});
