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
}: {
  sheet: Sheet;
  onSettle: (outcome: PurchaseOutcome) => void;
  theme?: "light" | "dark";
  bottomInset?: number;
  cornerRadius?: number;
  appName?: string;
  failing?: boolean;
}) => {
  const [failed, setFailed] = React.useState(false);
  const fail = React.useCallback(() => setFailed(true), []);
  const named = appName === undefined ? {} : { appName };
  return (
    <div
      className="absolute inset-0 flex flex-col justify-end"
      data-testid="purchase-sheet"
      data-sheet={sheet.kind}
    >
      <button
        type="button"
        aria-label="Cancel purchase"
        className="sw-pay-backdrop absolute inset-0 cursor-default bg-black/35"
        onClick={() => onSettle(failed ? "failed" : "abandoned")}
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
          {...named}
        />
      ) : sheet.kind === "playStore" ? (
        <PlayStoreSheet
          sheet={sheet}
          theme={theme}
          failing={failing}
          bottomInset={bottomInset}
          onFailed={fail}
          onSettle={onSettle}
          {...named}
        />
      ) : sheet.kind === "embedded" ? (
        <EmbeddedSheet
          sheet={sheet}
          failing={failing}
          bottomInset={bottomInset}
          onFailed={fail}
          onSettle={onSettle}
          {...(cornerRadius === undefined ? {} : { cornerRadius })}
        />
      ) : (
        <CustomStoreSheet
          sheet={sheet}
          failing={failing}
          bottomInset={bottomInset}
          onFailed={fail}
          onSettle={onSettle}
        />
      )}
    </div>
  );
};
