import * as React from "react";
import {
  useHaptics,
  useProducts,
  usePurchase,
  useTranslation,
  type ProductReference,
} from "superwall/hooks";
import { useRouter } from "superwall/navigation";

const REASONS = [
  { id: "price", offer: "cheaper" },
  { id: "trial", offer: "yearlyTrial" },
  { id: "monthly", offer: "monthlyInApp" },
  { id: "web", offer: "monthly" },
  { id: "other" },
] as const satisfies readonly { id: string; offer?: ProductReference }[];

type Reason = (typeof REASONS)[number];

/**
 * Asked after a purchase was abandoned, in the app or in Safari. Each answer
 * offers a checkout that fits it: in the app through the App Store, or on
 * the web, which teleports again (or opens Stripe's hosted page without a
 * teleport, which the studio answers with a toast).
 */
export function ExitSurvey({ from }: { from: "app" | "safari" }) {
  const router = useRouter();
  const { t } = useTranslation();
  const haptics = useHaptics();
  const { getProduct } = useProducts();
  const { purchase } = usePurchase();
  const [reason, setReason] = React.useState<Reason>();
  const [notice, setNotice] = React.useState<string>();
  const offer = reason !== undefined && "offer" in reason ? reason.offer : undefined;
  const product = offer === undefined ? undefined : getProduct(offer);
  const web = reason?.id === "web";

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
        {t("common.close")}
      </button>

      <div className="lede">
        <h1>{t("survey.title")}</h1>
        <p>
          {t(from === "safari" ? "survey.fromSafari" : "survey.fromApp")} {t("survey.pick")}
        </p>
      </div>

      <ul className="choices">
        {REASONS.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              className="choice"
              aria-pressed={reason?.id === entry.id}
              onClick={() => {
                haptics.selection();
                setNotice(entry.id === "other" ? t("survey.thanks") : undefined);
                setReason(entry);
              }}
            >
              <span className="choice-label">{t(`survey.reasons.${entry.id}`)}</span>
            </button>
          </li>
        ))}
      </ul>

      <div className="actions">
        {notice ? (
          <p className="notice" role="status">
            {notice}
          </p>
        ) : null}
        {offer !== undefined && reason !== undefined && reason.id !== "other" ? (
          <div className="offer">
            <span className="offer-title">{t(`survey.offers.${reason.id}.title`)}</span>
            <span className="offer-body">{t(`survey.offers.${reason.id}.body`)}</span>
            <button
              type="button"
              className="button button--primary"
              onClick={async () => {
                haptics.light();
                setNotice(undefined);
                const result = await purchase(offer);
                if (result.status === "completed") haptics.success();
                else
                  setNotice(t(result.status === "failed" ? "survey.failed" : "survey.abandoned"));
              }}
            >
              {web
                ? t("survey.buyWeb")
                : product?.variables.price
                  ? t("survey.buy", { price: product.variables.price })
                  : t("survey.buyBare")}
            </button>
          </div>
        ) : null}
      </div>
    </main>
  );
}
