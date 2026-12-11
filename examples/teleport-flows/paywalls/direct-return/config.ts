import { definePaywall } from "superwall/config";

export default definePaywall({
  name: "Teleport: straight back to the app",

  /**
   * Like app-to-web, but a purchase in Safari opens the app at once
   * (`completion: "direct"`).
   */
  platforms: ["ios", "web"],
  background: { light: "#fdfef6", dark: "#0c0d0f" },
  transition: "shift",
  teleport: { route: "checkout", completion: "direct" },
  checkout: { mode: "applePay" },
  products: {
    trial: "test:price_1R7OiTBmoUO4I4NSACz7JoAy:3days-free",
    monthly: "test:price_1RJpYPBmoUO4I4NSX0AUMLee:no-trial",
  },
});
