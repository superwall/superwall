import type { PurchaseSheet, PurchaseSheetKind } from "../../lib/purchaseSheet";
import { productSummary } from "../../lib/products";
import { IOS_FONT, IOS_PALETTE, IosButton, iosType } from "./ios";

const PAID_WITH: Record<PurchaseSheetKind, string> = {
  applePay: "Paid with Apple Pay",
  embedded: "Paid by card through Stripe",
  appStore: "Bought through the App Store",
  playStore: "Bought through Google Play",
  customStore: "Bought through the custom store",
};

const ANDROID_FONT = 'Roboto, "Google Sans", system-ui, sans-serif';

const ANDROID = {
  light: { page: "#f8f9fa", label: "#1f1f1f", secondary: "#444746", accent: "#0b57d0" },
  dark: { page: "#131314", label: "#e3e3e3", secondary: "#c4c7c5", accent: "#a8c7fa" },
} as const;

const SUCCESS_GREEN = { light: "#34c759", dark: "#30d158" } as const;

const Check = ({ color }: { color: string }) => (
  <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="32" fill={color} />
    <path
      d="M19 33.5 27.5 42 45 23"
      fill="none"
      stroke="#ffffff"
      strokeWidth="5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const PurchaseComplete = ({
  purchase,
  theme = "light",
  closing = false,
  onBack,
}: {
  purchase: PurchaseSheet;
  theme?: "light" | "dark";
  closing?: boolean;
  onBack: () => void;
}) => {
  const android = purchase.platform === "Android";
  const summary = productSummary(purchase.product.variables);
  const ios = IOS_PALETTE[theme];
  const colors = android
    ? ANDROID[theme]
    : {
        page: theme === "dark" ? "#000000" : ios.sheet,
        label: ios.label,
        secondary: ios.secondary,
      };
  return (
    <div
      className="sw-purchased absolute inset-0 flex flex-col items-center justify-center px-8 text-center"
      data-testid="purchase-complete"
      data-state={closing ? "closed" : "open"}
      data-sheet={purchase.kind}
      aria-hidden={closing || undefined}
      onPointerDown={(event) => event.stopPropagation()}
      style={{
        background: colors.page,
        color: colors.label,
        fontFamily: android ? ANDROID_FONT : IOS_FONT,
      }}
    >
      <Check color={SUCCESS_GREEN[theme]} />
      <h2
        className="mt-5"
        style={{ ...iosType(22), fontWeight: android ? 500 : 700, lineHeight: "28px" }}
      >
        Purchase complete
      </h2>
      <p className="mt-2" style={{ ...iosType(17), lineHeight: "22px" }}>
        {purchase.product.reference}
        {summary.price ? ` · ${summary.price}` : ""}
      </p>
      {summary.trial && (
        <p style={{ ...iosType(15), lineHeight: "20px", color: colors.secondary }}>
          {summary.trial}
        </p>
      )}
      <p className="mt-3" style={{ ...iosType(13), lineHeight: "18px", color: colors.secondary }}>
        {PAID_WITH[purchase.kind]}. The paywall closed and the user now has access.
      </p>
      <p
        className="mt-1 max-w-full truncate font-mono"
        style={{ fontSize: 11, lineHeight: "16px", color: colors.secondary }}
      >
        {purchase.product.productId}
      </p>
      <div className="mt-8">
        {android ? (
          <button
            type="button"
            onClick={onBack}
            className="sw-pay-press rounded-full"
            style={{
              height: 40,
              padding: "0 24px",
              background: ANDROID[theme].accent,
              color: theme === "dark" ? "#062e6f" : "#ffffff",
              fontSize: 14,
              fontWeight: 500,
              letterSpacing: 0.1,
              cursor: "pointer",
            }}
          >
            Back to paywall
          </button>
        ) : (
          <IosButton palette={ios} height={50} onClick={onBack}>
            Back to paywall
          </IosButton>
        )}
      </div>
    </div>
  );
};
