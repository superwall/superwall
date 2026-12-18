import { definePaywall } from "superwall/config";

export default definePaywall({
  products: { primary: "demo_monthly" },
  background: { light: "#ffffff", dark: "#0d0f12" },
  notifications: {
    trialReminder: { title: "reminder.title", body: "Keep Pro.", beforeTrialEndDays: 2 },
  },
});
