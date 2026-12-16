import { useActions, useProducts, usePurchase } from "superwall/hooks";

export default function Plans() {
  const { getProduct } = useProducts();
  const { purchase, transaction } = usePurchase();
  const { close } = useActions();
  return (
    <main>
      <button id="buy" onClick={() => purchase("annual")}>
        {getProduct("annual")?.variables.price}
      </button>
      <output>{transaction?.status}</output>
      <button id="close" onClick={() => close()}>
        Close
      </button>
    </main>
  );
}
