import type { PurchaseOutcome } from "@superwall/host";
import { productSummary } from "../../lib/products";
import type { PurchaseSheet as Sheet } from "../../lib/purchaseSheet";
import { ApplePaySheet } from "./ApplePaySheet";
import { AppStoreSheet } from "./AppStoreSheet";

export const PurchaseSheet = ({
  sheet,
  onSettle,
  theme = "light",
  bottomInset = 0,
  appName,
  failing = false,
}: {
  sheet: Sheet;
  onSettle: (outcome: PurchaseOutcome) => void;
  theme?: "light" | "dark";
  bottomInset?: number;
  appName?: string;
  failing?: boolean;
}) => (
  <div
    className="absolute inset-0 flex flex-col justify-end"
    data-testid="purchase-sheet"
    data-sheet={sheet.kind}
  >
    <button
      type="button"
      aria-label="Cancel purchase"
      className="sw-pay-backdrop absolute inset-0 cursor-default bg-black/35"
      onClick={() => onSettle("abandoned")}
    />
    {sheet.kind === "applePay" ? (
      <ApplePaySheet
        sheet={sheet}
        theme={theme}
        failing={failing}
        onSettle={onSettle}
        {...(appName === undefined ? {} : { merchant: appName })}
      />
    ) : sheet.kind === "appStore" ? (
      <AppStoreSheet
        sheet={sheet}
        theme={theme}
        failing={failing}
        onSettle={onSettle}
        {...(appName === undefined ? {} : { appName })}
      />
    ) : (
      <PlainSheet sheet={sheet} onSettle={onSettle} theme={theme} bottomInset={bottomInset} />
    )}
  </div>
);

const PlainSheet = ({
  sheet,
  onSettle,
  theme,
  bottomInset,
}: {
  sheet: Sheet;
  onSettle: (outcome: PurchaseOutcome) => void;
  theme: "light" | "dark";
  bottomInset: number;
}) => {
  const dark = theme === "dark";
  const summary = productSummary(sheet.product.variables);
  return (
    <div
      role="dialog"
      aria-label={`Purchase ${sheet.product.reference}`}
      className="relative flex flex-col gap-3 rounded-t-[28px] px-5 pt-5 font-sans"
      style={{
        paddingBottom: bottomInset + 20,
        background: dark ? "#1c1c1e" : "#ffffff",
        color: dark ? "#ffffff" : "#000000",
      }}
    >
      <span className="text-base font-semibold">{sheet.product.reference}</span>
      {summary.price && <span className="text-sm opacity-70">{summary.price}</span>}
      {summary.trial && <span className="text-sm opacity-70">{summary.trial}</span>}
      <div className="flex gap-2">
        <button type="button" className="sw-btn flex-1" onClick={() => onSettle("abandoned")}>
          Cancel
        </button>
        <button
          type="button"
          className="sw-btn sw-btn--primary flex-1"
          onClick={() => onSettle("completed")}
        >
          Confirm
        </button>
      </div>
    </div>
  );
};
