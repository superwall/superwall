import { definePaywall } from "superwall/config";

export default definePaywall({
  name: "Teleport: app to web",

  /**
   * Get started opens `checkout` in Safari. Paying there ends on "You're all
   * set" with a Return to App button (`completion: "confirmation"`).
   */
  platforms: ["ios", "web"],
  background: { light: "#fdfef6", dark: "#0c0d0f" },
  transition: "shift",
  teleport: { route: "checkout" },
  checkout: { mode: "applePay" },
  products: {
    trial: "test:price_1R7OiTBmoUO4I4NSACz7JoAy:3days-free",
    monthly: "test:price_1RJpYPBmoUO4I4NSX0AUMLee:no-trial",
  },
});
