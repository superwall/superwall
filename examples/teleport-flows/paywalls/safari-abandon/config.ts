import { definePaywall } from "superwall/config";

export default definePaywall({
  name: "Abandon in Safari",

  /**
   * A Stripe purchase teleports to `checkout`. Closing Apple Pay there offers
   * a way back that tells the app why; back in the app the purchase resolves
   * `abandoned` and the exit survey opens.
   */
  platforms: ["ios", "web"],
  background: { light: "#fdfef6", dark: "#0c0d0f" },
  transition: "shift",
  teleport: {
    route: "checkout",
    fallbacks: { trial: "annual" },
    introductoryOfferEligibility: "eligible",
  },
  checkout: { mode: "applePay" },
  products: {
    trial: "test:price_1R7OiTBmoUO4I4NSACz7JoAy:3days-free",
    monthly: "test:price_1RJpYPBmoUO4I4NSX0AUMLee:no-trial",
    annual: "zero_6999_year",
    cheaper: "pro_999_month",
    yearlyTrial: "leo_premium_3999_year_trial",
    monthlyInApp: "zero_1899_month",
  },
});
