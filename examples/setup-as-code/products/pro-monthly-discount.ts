import { defineProduct } from "superwall/config";

export default defineProduct({
  identifier: "pro_999_month_discount",
  store: "app_store",
  name: "Pro monthly, discounted",
  price: { amount: 699, currency: "USD" },
  subscription: { period: "month", trialDays: 7 },
  entitlements: ["pro"],
});
