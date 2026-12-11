import { definePaywall } from "superwall/config";

export default definePaywall({
  name: "Abandon in the app",

  /**
   * An App Store purchase. Closing the sheet opens the exit survey, where
   * every answer offers a checkout that fits it.
   */
  platforms: ["ios"],
  background: { light: "#fdfef6", dark: "#0c0d0f" },
  transition: "shift",
  products: {
    annual: "zero_6999_year",
    trial: "test:price_1R7OiTBmoUO4I4NSACz7JoAy:3days-free",
    monthly: "test:price_1RJpYPBmoUO4I4NSX0AUMLee:no-trial",
    cheaper: "pro_999_month",
    yearlyTrial: "leo_premium_3999_year_trial",
    monthlyInApp: "zero_1899_month",
  },
});
