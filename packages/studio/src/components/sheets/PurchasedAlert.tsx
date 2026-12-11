import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import { IOS_FONT, IOS_PALETTE, IosButton, iosType, type IosPalette } from "./ios";

export const ALERT_TITLE = "You’re all set.";
export const ALERT_MESSAGE = "Your purchase was successful.";

export const IosPurchasedAlert = ({
  palette,
  sandbox = false,
  onOk,
}: {
  palette: IosPalette;
  sandbox?: boolean;
  onOk: () => void;
}) => (
  <div
    className="pointer-events-none absolute inset-0 flex items-center justify-center"
    style={{ fontFamily: IOS_FONT }}
  >
    <div
      role="alertdialog"
      aria-label={ALERT_TITLE}
      className="sw-pay-alert pointer-events-auto flex flex-col"
      style={{
        width: 320,
        padding: "20px 16px 16px",
        borderRadius: 34,
        background: palette.alert,
        color: palette.label,
        border: `0.5px solid ${palette.alertRim}`,
        boxShadow: "inset 0 1px 1px rgba(255, 255, 255, 0.35), 0 12px 40px rgba(0, 0, 0, 0.18)",
      }}
    >
      <span style={{ padding: "0 16px", ...iosType(17), fontWeight: 600 }}>{ALERT_TITLE}</span>
      <span style={{ padding: "0 16px", ...iosType(15), color: palette.secondary }}>
        {ALERT_MESSAGE}
      </span>
      {sandbox && (
        <span style={{ padding: "18px 16px 0", ...iosType(15), color: palette.secondary }}>
          [Environment: Sandbox]
        </span>
      )}
      <IosButton palette={palette} height={48} weight={600} marginTop={19} onClick={onOk}>
        OK
      </IosButton>
    </div>
  </div>
);

const MATERIAL = {
  light: { surface: "#f0f4f9", title: "#1f1f1f", body: "#444746", accent: "#0b57d0" },
  dark: { surface: "#282a2c", title: "#e3e3e3", body: "#c4c7c5", accent: "#a8c7fa" },
} as const;

const AndroidPurchasedAlert = ({ theme, onOk }: { theme: "light" | "dark"; onOk: () => void }) => {
  const colors = MATERIAL[theme];
  return (
    <div
      className="pointer-events-none absolute inset-0 flex items-center justify-center"
      style={{ fontFamily: 'Roboto, "Google Sans", system-ui, sans-serif' }}
    >
      <div
        role="alertdialog"
        aria-label={ALERT_TITLE}
        className="sw-pay-alert pointer-events-auto flex flex-col"
        style={{
          width: 312,
          padding: "24px 24px 20px",
          borderRadius: 28,
          background: colors.surface,
        }}
      >
        <span style={{ fontSize: 24, lineHeight: "32px", color: colors.title }}>{ALERT_TITLE}</span>
        <span style={{ marginTop: 16, fontSize: 14, lineHeight: "20px", color: colors.body }}>
          {ALERT_MESSAGE}
        </span>
        <div className="flex justify-end" style={{ marginTop: 20 }}>
          <button
            type="button"
            onClick={onOk}
            className="rounded-full"
            style={{
              height: 40,
              padding: "0 12px",
              fontSize: 14,
              fontWeight: 500,
              letterSpacing: 0.1,
              color: colors.accent,
              cursor: "pointer",
            }}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
};

const DIM = {
  iOS: { light: "rgba(0, 0, 0, 0.2)", dark: "rgba(0, 0, 0, 0.48)" },
  Android: { light: "rgba(0, 0, 0, 0.32)", dark: "rgba(0, 0, 0, 0.32)" },
} as const;

export const PurchasedAlert = ({
  purchase,
  theme = "light",
  closing = false,
  onOk,
}: {
  purchase: PurchaseSheet;
  theme?: "light" | "dark";
  closing?: boolean;
  onOk: () => void;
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
  return (
    <div
      ref={root}
      tabIndex={-1}
      className="sw-purchased outline-none absolute inset-0"
      data-testid="purchased-alert"
      data-state={closing ? "closed" : "open"}
      data-sheet={purchase.kind}
      aria-hidden={closing || undefined}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        className="sw-purchased-dim absolute inset-0"
        style={{ background: DIM[purchase.platform][theme] }}
      />
      {purchase.platform === "Android" ? (
        <AndroidPurchasedAlert theme={theme} onOk={onOk} />
      ) : (
        <IosPurchasedAlert palette={IOS_PALETTE[theme]} onOk={onOk} />
      )}
    </div>
  );
};
