import * as React from "react";
import {
  useHaptics,
  useProducts,
  usePurchase,
  useTeleport,
  useTranslation,
  type ProductReference,
} from "superwall/hooks";
import { useRouter } from "superwall/navigation";

const PLANS = [
  { id: "trial", label: "checkout.trial" },
  { id: "monthly", label: "checkout.monthly" },
] as const satisfies readonly { id: ProductReference; label: string }[];

type Plan = (typeof PLANS)[number]["id"];

const isPlan = (reference: string | undefined): reference is Plan =>
  PLANS.some((plan) => plan.id === reference);

/**
 * The web half of a teleport: in an iOS app this route opens in Safari. With
 * `leaveOnAbandon`, closing the pay sheet offers a way back to the app that
 * tells it why, through `returnToApp({ data })`.
 */
export function WebCheckout({ leaveOnAbandon = false }: { leaveOnAbandon?: boolean }) {
  const router = useRouter();
  const { t } = useTranslation();
  const haptics = useHaptics();
  const { getProduct } = useProducts();
  const teleport = useTeleport();
  const { purchase, prefetch } = usePurchase();
  const tapped = teleport.status === "arrived" ? teleport.productReference : undefined;
  const [picked, setPicked] = React.useState<Plan>(isPlan(tapped) ? tapped : "trial");
  const [left, setLeft] = React.useState(false);
  const [notice, setNotice] = React.useState<string>();
  const selected = getProduct(picked);

  React.useEffect(() => {
    prefetch(picked);
  }, [prefetch, picked]);

  return (
    <main className="page">
      <button
        type="button"
        className="link link--back"
        onClick={() => {
          haptics.light();
          router.back();
        }}
      >
        {t("common.back")}
      </button>

      <div className="lede">
        <h1>{t("checkout.title")}</h1>
        <p>{t("checkout.body")}</p>
        {teleport.status === "arrived" ? <p className="notice">{t("checkout.fromApp")}</p> : null}
      </div>

      <div className="plans">
        {PLANS.map((plan) => (
          <button
            key={plan.id}
            type="button"
            className="plan"
            aria-pressed={picked === plan.id}
            onClick={() => {
              haptics.selection();
              setPicked(plan.id);
            }}
          >
            <span className="plan-label">{t(plan.label)}</span>
            <span className="plan-price">
              {getProduct(plan.id)?.variables.price ?? t("common.empty")}
            </span>
          </button>
        ))}
      </div>

      <div className="actions">
        {left ? (
          <div className="offer" role="status">
            <span className="offer-title">{t("checkout.leftTitle")}</span>
            <span className="offer-body">{t("checkout.leftBody")}</span>
            <button
              type="button"
              className="button"
              onClick={() => {
                haptics.light();
                void teleport.returnToApp({ data: { left: "checkout", plan: picked } });
              }}
            >
              {t("checkout.leftCta")}
            </button>
          </div>
        ) : null}
        {notice ? (
          <p className="notice" role="status">
            {notice}
          </p>
        ) : null}
        <button
          type="button"
          className="button button--primary"
          onClick={async () => {
            haptics.light();
            setNotice(undefined);
            setLeft(false);
            const result = await purchase(picked);
            if (result.status === "completed") haptics.success();
            else if (result.status === "failed") setNotice(t("checkout.failed"));
            else if (leaveOnAbandon) setLeft(true);
          }}
        >
          {selected?.variables.price
            ? t("checkout.cta", { price: selected.variables.price })
            : t("checkout.ctaBare")}
        </button>
      </div>
    </main>
  );
}
