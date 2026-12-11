import * as React from "react";
import { useHaptics, useProducts, usePurchase } from "superwall/hooks";
import { Intro } from "@/components/Intro";

export default function Index() {
  const haptics = useHaptics();
  const { getProduct } = useProducts();
  const { purchase } = usePurchase();
  const [notice, setNotice] = React.useState<string>();
  const annual = getProduct("annual")?.variables.price;
  const trial = getProduct("trial")?.variables.price;
  const buy = async (reference: "annual" | "trial") => {
    haptics.light();
    setNotice(undefined);
    const result = await purchase(reference);
    if (result.status === "completed") haptics.success();
    else
      setNotice(
        result.status === "failed" ? "That didn't go through." : "No worries, take your time.",
      );
  };
  return (
    <Intro
      title="Pick how you pay"
      body="Buy in the app with the App Store, or pay on the web with Apple Pay in Safari."
      {...(notice ? { notice } : {})}
    >
      <button type="button" className="button button--primary" onClick={() => void buy("annual")}>
        {annual ? `Buy in the app · ${annual}` : "Buy in the app"}
      </button>
      <p className="or">or</p>
      <button type="button" className="button" onClick={() => void buy("trial")}>
        {trial ? `Pay on the web · ${trial}` : "Pay on the web"}
      </button>
    </Intro>
  );
}
