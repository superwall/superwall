import { useHaptics, useProducts, usePurchase } from "superwall/hooks";
import { useRouter } from "superwall/navigation";
import { Intro } from "@/components/Intro";

export default function Index() {
  const router = useRouter();
  const haptics = useHaptics();
  const { getProduct } = useProducts();
  const { purchase } = usePurchase();
  const price = getProduct("annual")?.variables.price;
  return (
    <Intro title="Go Pro" body="Everything unlocked, billed yearly through the App Store.">
      <button
        type="button"
        className="button button--primary"
        onClick={async () => {
          haptics.light();
          const result = await purchase("annual");
          if (result.status === "completed") haptics.success();
          else if (result.status === "abandoned") router.push("survey");
        }}
      >
        {price ? `Subscribe · ${price}` : "Subscribe"}
      </button>
    </Intro>
  );
}
