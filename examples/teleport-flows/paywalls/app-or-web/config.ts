import { definePaywall } from "superwall/config";

export default definePaywall({
  name: "Teleport: in the app or on the web",

  /**
   * Two ways to pay from the first page: the App Store in the app, or Stripe
   * in Safari. Buying the Stripe product teleports to `checkout` with it
   * picked.
   */
  platforms: ["ios", "web"],
  background: { light: "#fdfef6", dark: "#0c0d0f" },
  transition: "shift",
  teleport: { route: "checkout", fallbacks: { trial: "annual", monthly: "annual" } },
  checkout: { mode: "applePay" },
  products: {
    trial: "test:price_1R7OiTBmoUO4I4NSACz7JoAy:3days-free",
    monthly: "test:price_1RJpYPBmoUO4I4NSX0AUMLee:no-trial",
    annual: "zero_6999_year",
  },
});
