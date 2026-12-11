import { useHaptics, useProducts, usePurchase, useTeleport } from "superwall/hooks";
import { useRouter } from "superwall/navigation";
import { Intro } from "@/components/Intro";

export default function Index() {
  const router = useRouter();
  const haptics = useHaptics();
  const { getProduct } = useProducts();
  const { purchase } = usePurchase();
  useTeleport({
    onReturnData: (data) => console.log("[teleport] the page said", data),
  });
  const price = getProduct("trial")?.variables.price;
  return (
    <Intro title="Go Pro" body="Start with 3 days free. You pay in Safari with Apple Pay.">
      <button
        type="button"
        className="button button--primary"
        onClick={async () => {
          haptics.light();
          const result = await purchase("trial");
          if (result.status === "completed") haptics.success();
          else if (result.status === "abandoned") router.push("survey");
        }}
      >
        {price ? `Start free trial · then ${price}` : "Start free trial"}
      </button>
    </Intro>
  );
}
