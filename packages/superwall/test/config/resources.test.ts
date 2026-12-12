import { describe, expect, it } from "vitest";
import { defineCampaign, defineProduct } from "../../src/config";

describe("defineCampaign and defineProduct", () => {
  it("return the definition as written", () => {
    const campaign = {
      placements: ["onboarding_end"],
      audiences: [{ id: "everyone", variants: [{ holdout: true as const, percentage: 100 }] }],
    };
    const product = {
      identifier: "com.app.pro",
      store: "app_store" as const,
      entitlements: ["pro"],
    };
    expect(defineCampaign(campaign)).toBe(campaign);
    expect(defineProduct(product)).toBe(product);
  });
});
