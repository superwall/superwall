import { defineProduct } from "superwall/config";

export default defineProduct({
  identifier: "pro_999_month",
  store: "app_store",
  name: "Pro monthly",
  price: { amount: 999, currency: "USD" },
  subscription: { period: "month" },
  entitlements: ["pro"],
});
