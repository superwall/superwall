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
  closing = false,
}: {
  sheet: Sheet;
  onSettle: (outcome: PurchaseOutcome) => void;
  theme?: "light" | "dark";
  bottomInset?: number;
  cornerRadius?: number;
  appName?: string;
  closing?: boolean;
}) => {
  const [sheetBackdrop, setBackdrop] = React.useState<PurchaseOutcome | null>("abandoned");
  const [paying, setPaying] = React.useState(false);
  const [walletBackdrop, setWalletBackdrop] = React.useState<PurchaseOutcome | null>("abandoned");
  const backdrop = paying ? walletBackdrop : sheetBackdrop;
  const fromWallet = (outcome: PurchaseOutcome) => {
    if (outcome === "abandoned") setPaying(false);
    else onSettle(outcome);
  };
  const name = appName ?? sheet.appName;
  const named = name === undefined ? {} : { appName: name };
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
          if (backdrop !== null) (paying ? fromWallet : onSettle)(backdrop);
        }}
      />
      {sheet.kind === "applePay" ? (
        <ApplePaySheet
          sheet={sheet}
          theme={theme}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
          screenRadius={cornerRadius}
          {...(name === undefined ? {} : { merchant: name })}
        />
      ) : sheet.kind === "appStore" ? (
        <AppStoreSheet
          sheet={sheet}
          theme={theme}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
          screenRadius={cornerRadius}
          {...named}
        />
      ) : sheet.kind === "playStore" ? (
        <PlayStoreSheet
          sheet={sheet}
          theme={theme}
          bottomInset={bottomInset}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
          {...named}
        />
      ) : sheet.kind === "embedded" ? (
        <>
          <div className="contents" inert={paying} aria-hidden={paying || undefined}>
            <EmbeddedSheet
              sheet={sheet}
              bottomInset={bottomInset}
              wallet={sheet.wallet === true}
              onApplePay={() => {
                setWalletBackdrop("abandoned");
                setPaying(true);
              }}
              onBackdrop={setBackdrop}
              onSettle={onSettle}
              {...named}
              {...(cornerRadius === undefined ? {} : { cornerRadius })}
            />
          </div>
          {paying && (
            <>
              <div
                aria-hidden="true"
                data-testid="wallet-backdrop"
                className="sw-pay-backdrop absolute inset-0 bg-black/20"
                onClick={() => {
                  if (walletBackdrop !== null) fromWallet(walletBackdrop);
                }}
              />
              <ApplePaySheet
                sheet={sheet}
                theme={theme}
                onBackdrop={setWalletBackdrop}
                onSettle={fromWallet}
                screenRadius={cornerRadius}
                {...(name === undefined ? {} : { merchant: name })}
              />
            </>
          )}
        </>
      ) : (
        <CustomStoreSheet
          sheet={sheet}
          bottomInset={bottomInset}
          screenRadius={cornerRadius}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
        />
      )}
    </div>
  );
};
