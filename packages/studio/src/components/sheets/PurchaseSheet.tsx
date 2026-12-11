import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet as Sheet } from "../../lib/purchaseSheet";
import { ApplePaySheet } from "./ApplePaySheet";
import { AppStoreSheet } from "./AppStoreSheet";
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
  const root = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const node = root.current;
    if (!node) return undefined;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let scope = node.parentElement;
    while (scope && scope.querySelectorAll("iframe").length === 0) scope = scope.parentElement;
    const frames = Array.from(scope?.querySelectorAll("iframe") ?? []);
    for (const frame of frames) frame.setAttribute("inert", "");
    node.focus({ preventScroll: true });
    return () => {
      for (const frame of frames) frame.removeAttribute("inert");
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  const [backdrop, setBackdrop] = React.useState<PurchaseOutcome | null>("abandoned");
  const name = appName ?? sheet.appName;
  const named = {
    ...(name === undefined ? {} : { appName: name }),
    ...(sheet.appIcon === undefined ? {} : { appIcon: sheet.appIcon }),
  };
  return (
    <div
      ref={root}
      tabIndex={-1}
      className="sw-pay outline-none absolute inset-0 flex flex-col justify-end"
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
      ) : (
        <PlayStoreSheet
          sheet={sheet}
          theme={theme}
          bottomInset={bottomInset}
          onBackdrop={setBackdrop}
          onSettle={onSettle}
          {...named}
        />
      )}
    </div>
  );
};
