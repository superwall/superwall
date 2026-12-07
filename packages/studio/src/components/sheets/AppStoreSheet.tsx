import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import { IOS_FONT, IOS_PALETTE, IosCloseButton, IosPanel, IosRing, type IosPalette } from "./ios";
import { longDate, quoteFor, recurring, trialDays, trialLength } from "./quote";
import { useTimeline } from "./timeline";

export type AppStoreStep = "ready" | "processing" | "purchased";

const BACKDROP: Record<AppStoreStep, PurchaseOutcome | null> = {
  ready: "abandoned",
  processing: null,
  purchased: null,
};

export const APP_STORE_TIMING = { processing: 1200 } as const;

const TESTING_NOTE =
  "For testing purposes only. You will not be charged for confirming this purchase.";

const Block = ({
  palette,
  title,
  detail,
}: {
  palette: IosPalette;
  title: string;
  detail: string;
}) => (
  <div className="flex flex-col" style={{ marginBottom: 10 }}>
    <span style={{ fontSize: 17, fontWeight: 600, lineHeight: "22px" }}>{title}</span>
    <span style={{ fontSize: 13, color: palette.secondary, lineHeight: "17px" }}>{detail}</span>
  </div>
);

const PurchasedAlert = ({ palette, onOk }: { palette: IosPalette; onOk: () => void }) => (
  <div
    className="pointer-events-none absolute inset-0 flex items-center justify-center"
    style={{ fontFamily: IOS_FONT }}
  >
    <div
      role="alertdialog"
      aria-label="You’re all set."
      className="sw-pay-alert pointer-events-auto flex flex-col"
      style={{
        width: 320,
        padding: "20px 16px 16px",
        borderRadius: 34,
        background: palette.alert,
        color: palette.label,
        border: `0.5px solid ${palette.alertRim}`,
        boxShadow: "inset 0 1px 1px rgba(255, 255, 255, 0.35), 0 12px 40px rgba(0, 0, 0, 0.18)",
        backdropFilter: "blur(20px)",
      }}
    >
      <span style={{ padding: "0 16px", fontSize: 17, fontWeight: 600 }}>You’re all set.</span>
      <span style={{ padding: "0 16px", fontSize: 15, color: palette.secondary }}>
        Your purchase was successful.
      </span>
      <span style={{ padding: "18px 16px 0", fontSize: 15, color: palette.secondary }}>
        [Environment: Sandbox]
      </span>
      <button
        type="button"
        onClick={onOk}
        className="rounded-full text-white"
        style={{
          marginTop: 19,
          height: 48,
          background: palette.blue,
          fontSize: 17,
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        OK
      </button>
    </div>
  </div>
);

export const AppStoreSheet = ({
  sheet,
  theme = "light",
  appName = "Your App",
  failing = false,
  onBackdrop,
  now,
  onSettle,
  screenRadius,
}: {
  sheet: PurchaseSheet;
  theme?: "light" | "dark";
  appName?: string;
  failing?: boolean;
  onBackdrop?: (outcome: PurchaseOutcome | null) => void;
  now?: Date;
  onSettle: (outcome: PurchaseOutcome) => void;
  screenRadius?: number | undefined;
}) => {
  const palette = IOS_PALETTE[theme];
  const quote = React.useMemo(() => quoteFor(sheet.product, now), [sheet.product, now]);
  const subscription = quote.period !== undefined;
  const regular = recurring(quote);
  const [step, setStep] = React.useState<AppStoreStep>("ready");
  const timeline = useTimeline();
  React.useEffect(() => onBackdrop?.(BACKDROP[step]), [onBackdrop, step]);

  const buy = () => {
    setStep("processing");
    timeline.run([
      [
        APP_STORE_TIMING.processing,
        failing ? () => onSettle("failed") : () => setStep("purchased"),
      ],
    ]);
  };

  if (step === "purchased") {
    return <PurchasedAlert palette={palette} onOk={() => onSettle("completed")} />;
  }

  return (
    <IosPanel label="App Store" palette={palette} screenRadius={screenRadius}>
      <div data-step={step} data-testid="app-store-sheet" className="relative flex flex-col">
        <IosCloseButton
          palette={palette}
          disabled={step !== "ready"}
          dimWhenDisabled={false}
          onClick={() => onSettle("abandoned")}
        />
        <div className="flex flex-col items-center text-center" style={{ paddingTop: 26 }}>
          <span style={{ fontSize: 20, fontWeight: 600, lineHeight: "26px" }}>App Store</span>
          <span style={{ marginTop: 24, fontSize: 20, fontWeight: 600, lineHeight: "26px" }}>
            {quote.name}
          </span>
          <span style={{ fontSize: 17, color: palette.secondary, lineHeight: "22px" }}>
            {appName}
          </span>
          {subscription && (
            <span style={{ fontSize: 17, color: palette.secondary, lineHeight: "22px" }}>
              Subscription
            </span>
          )}
        </div>
        {step === "processing" ? (
          <div
            className="flex justify-center"
            role="status"
            aria-label="Processing"
            style={{ padding: "61px 0 22px" }}
          >
            <IosRing color={palette.blue} />
          </div>
        ) : (
          <>
            <div
              style={{
                margin: "22px 7px 0",
                padding: "10px 16px 10px",
                borderRadius: 22,
                background: palette.row,
              }}
            >
              {quote.trial && (
                <Block
                  palette={palette}
                  title={
                    quote.trial.free
                      ? `${trialLength(quote.trial.days)} free trial`
                      : `${quote.trial.price} for ${trialDays(quote.trial.days)}`
                  }
                  detail="Starting today"
                />
              )}
              {regular && (
                <Block
                  palette={palette}
                  title={regular}
                  detail={
                    quote.renewsOn ? `Starting ${longDate(quote.renewsOn)}` : "Starting today"
                  }
                />
              )}
              <div
                style={{
                  paddingTop: quote.trial || regular ? 10 : 0,
                  borderTop: quote.trial || regular ? `0.5px solid ${palette.separator}` : "none",
                  fontSize: 13,
                  lineHeight: "17px",
                }}
              >
                {TESTING_NOTE}
              </div>
            </div>
            <div className="flex justify-center" style={{ margin: "66px 0 32px" }}>
              <button
                type="button"
                onClick={buy}
                className="rounded-full text-white"
                style={{
                  minWidth: 122,
                  padding: "0 24px",
                  height: 44,
                  background: palette.blue,
                  fontSize: 17,
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                {subscription ? "Subscribe" : "Buy"}
              </button>
            </div>
          </>
        )}
      </div>
    </IosPanel>
  );
};
