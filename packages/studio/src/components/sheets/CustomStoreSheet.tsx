import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import { BoxIcon } from "../icons";
import { quoteFor, recurring, trialDays } from "./quote";
import { useTimeline } from "./timeline";

export type CustomStoreStep = "ready" | "processing" | "failed";

const BACKDROP: Record<CustomStoreStep, PurchaseOutcome | null> = {
  ready: "abandoned",
  processing: null,
  failed: "failed",
};

export const CUSTOM_STORE_TIMING = { processing: 900 } as const;

const storeIdOf = (productId: string): string => productId.replace(/^custom\|/, "");

export const CustomStoreSheet = ({
  sheet,
  failing = false,
  bottomInset = 0,
  onBackdrop,
  onSettle,
}: {
  sheet: PurchaseSheet;
  failing?: boolean;
  bottomInset?: number;
  onBackdrop?: (outcome: PurchaseOutcome | null) => void;
  onSettle: (outcome: PurchaseOutcome) => void;
}) => {
  const quote = React.useMemo(() => quoteFor(sheet.product), [sheet.product]);
  const regular = recurring(quote);
  const [step, setStep] = React.useState<CustomStoreStep>("ready");
  const timeline = useTimeline();
  React.useEffect(() => onBackdrop?.(BACKDROP[step]), [onBackdrop, step]);
  const failed = step === "failed";

  const complete = () => {
    setStep("processing");
    timeline.run([
      [
        CUSTOM_STORE_TIMING.processing,
        failing ? () => setStep("failed") : () => onSettle("completed"),
      ],
    ]);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Custom store checkout"
      data-testid="custom-store-sheet"
      data-step={step}
      className="sw-pay-sheet relative flex flex-col gap-4 rounded-t-[28px] border-t border-border bg-popover px-5 pt-5 font-sans text-foreground"
      style={{ paddingBottom: bottomInset + 20 }}
    >
      <div className="flex items-center gap-2 text-xs text-fg-secondary">
        <BoxIcon className="size-3.5" />
        <span>Custom store checkout</span>
        <code className="ml-auto truncate font-mono">{storeIdOf(sheet.product.productId)}</code>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-base font-semibold">{quote.name}</span>
        {quote.trial && (
          <span className="text-sm">
            {quote.trial.free
              ? `${trialDays(quote.trial.days)} free`
              : `${quote.trial.price} for ${trialDays(quote.trial.days)}`}
          </span>
        )}
        {regular && (
          <span className={quote.trial ? "text-sm text-fg-secondary" : "text-sm"}>
            {quote.trial ? `Then ${regular}` : regular}
          </span>
        )}
      </div>
      {failed ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          The store reported the payment as failed.
        </p>
      ) : (
        <p className="m-0 text-sm text-fg-secondary">
          On a device, your store’s own checkout opens here.
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          className="sw-btn flex-1"
          disabled={step === "processing"}
          onClick={() => onSettle(failed ? "failed" : "abandoned")}
        >
          {failed ? "Close" : "Cancel"}
        </button>
        {!failed && (
          <button
            type="button"
            className="sw-btn sw-btn--primary flex-1"
            disabled={step === "processing"}
            onClick={complete}
          >
            {step === "processing" ? "Processing…" : "Complete purchase"}
          </button>
        )}
      </div>
    </div>
  );
};
