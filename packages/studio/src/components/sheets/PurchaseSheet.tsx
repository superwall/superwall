import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet as Sheet } from "../../lib/purchaseSheet";
import { ApplePaySheet } from "./ApplePaySheet";
import { AppStoreSheet } from "./AppStoreSheet";
import { CustomStoreSheet } from "./CustomStoreSheet";
import { EmbeddedSheet } from "./EmbeddedSheet";
import { PlayStoreSheet } from "./PlayStoreSheet";

export const PurchaseSheet = ({
  sheet,
  onSettle,
  theme = "light",
  bottomInset = 0,
  cornerRadius,
  appName,
  failing = false,
  closing = false,
}: {
  sheet: Sheet;
  onSettle: (outcome: PurchaseOutcome) => void;
  theme?: "light" | "dark";
  bottomInset?: number;
  cornerRadius?: number;
  appName?: string;
  failing?: boolean;
  closing?: boolean;
}) => {
  const [backdrop, setBackdrop] = React.useState<PurchaseOutcome | null>("abandoned");
  const named = appName === undefined ? {} : { appName };
  return (
    <div
      className="sw-pay absolute inset-0 flex flex-col justify-end"
      data-testid="purchase-sheet"
      data-state={closing ? "closed" : "open"}
      aria-hidden={closing || undefined}
      data-sheet={sheet.kind}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        aria-label="Cancel purchase"
        className="sw-pay-backdrop absolute inset-0 cursor-default bg-black/35"
        disabled={closing || backdrop === null}
        onClick={() => {
          if (backdrop !== null) onSettle(backdrop);
        }}
      />
      {sheet.kind === "applePay" ? (
        <ApplePaySheet
          sheet={sheet}
          theme={theme}
          failing={failing}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
          screenRadius={cornerRadius}
          {...(appName === undefined ? {} : { merchant: appName })}
        />
      ) : sheet.kind === "appStore" ? (
        <AppStoreSheet
          sheet={sheet}
          theme={theme}
          failing={failing}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
          screenRadius={cornerRadius}
          {...named}
        />
      ) : sheet.kind === "playStore" ? (
        <PlayStoreSheet
          sheet={sheet}
          theme={theme}
          failing={failing}
          bottomInset={bottomInset}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
          {...named}
        />
      ) : sheet.kind === "embedded" ? (
        <EmbeddedSheet
          sheet={sheet}
          failing={failing}
          bottomInset={bottomInset}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
          {...(cornerRadius === undefined ? {} : { cornerRadius })}
        />
      ) : (
        <CustomStoreSheet
          sheet={sheet}
          failing={failing}
          bottomInset={bottomInset}
          screenRadius={cornerRadius}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
        />
      )}
    </div>
  );
};
