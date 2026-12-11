import { defineCampaign } from "superwall/config";

export default defineCampaign({
  name: "Onboarding",
  placements: ["onboarding_complete"],
  audiences: [
    {
      id: "subscribers",
      rule: {
        operator: "and",
        conditions: [],
        entitlements: { type: "entitlement", rule: { type: "any_in_trial" } },
      },
      variants: [{ holdout: true, percentage: 100 }],
    },
    {
      id: "everyone-else",
      variants: [
        { paywall: "welcome", percentage: 50 },
        { paywall: "discount", percentage: 50 },
      ],
    },
  ],
});
