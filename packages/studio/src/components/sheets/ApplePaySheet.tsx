import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import { ApplePayMark, SheetAlertGlyph, SheetCheckGlyph, WalletCardGlyph } from "../icons";
import { IOS_PALETTE, IosCloseButton, IosPanel, IosSpokes, type IosPalette } from "./ios";
import { quoteFor, recurring, trialDays, type SheetQuote } from "./quote";
import { useTimeline } from "./timeline";

export type ApplePayStep = "ready" | "processing" | "finishing" | "done" | "failed";

const BACKDROP: Record<ApplePayStep, PurchaseOutcome | null> = {
  ready: "abandoned",
  processing: null,
  finishing: null,
  done: null,
  failed: "failed",
};

export const APPLE_PAY_TIMING = {
  processing: 700,
  finishing: 900,
  done: 900,
  failed: 1500,
} as const;

type Line = { label: string; value: string };

export const applePayLines = (quote: SheetQuote): Line[] => {
  const regular = recurring(quote);
  const lines: Line[] = [];
  if (quote.trial?.free)
    lines.push({ label: "Free Trial", value: `${trialDays(quote.trial.days)} free` });
  else if (quote.trial?.price)
    lines.push({
      label: "Trial",
      value: `${quote.trial.price} for ${trialDays(quote.trial.days)}`,
    });
  if (regular) lines.push({ label: quote.name, value: regular });
  return lines;
};

const CARD_GRADIENT = "linear-gradient(135deg, #1b3590 0%, #0f1c55 100%)";

const Card = ({ width, height, last }: { width: number; height: number; last: boolean }) => (
  <div
    className="relative"
    style={{
      width,
      height,
      borderRadius: 7,
      background: CARD_GRADIENT,
      boxShadow: "0 8px 24px rgba(27, 53, 144, 0.28)",
    }}
  >
    {last && (
      <span
        className="absolute font-semibold text-white"
        style={{ left: 11, bottom: 7, fontSize: 14, letterSpacing: 0.3 }}
      >
        •••• 1234
      </span>
    )}
  </div>
);

const CardStack = () => (
  <div className="relative flex items-center justify-center" style={{ height: 101 }}>
    <div
      className="absolute"
      style={{
        left: "50%",
        marginLeft: -127,
        width: 50,
        height: 67,
        borderRadius: 4,
        background: "linear-gradient(135deg, #1d86c7, #145f99)",
      }}
    />
    <div
      className="absolute"
      style={{
        left: "50%",
        marginLeft: 77,
        width: 50,
        height: 67,
        borderRadius: 4,
        background: "linear-gradient(135deg, #b52f1f, #861a12)",
      }}
    />
    <Card width={161} height={101} last />
  </div>
);

const Header = ({
  palette,
  merchant,
  amount,
  closable,
  onClose,
}: {
  palette: IosPalette;
  merchant: string;
  amount: string | undefined;
  closable: boolean;
  onClose: () => void;
}) => (
  <>
    <IosCloseButton palette={palette} disabled={!closable} onClick={onClose} />
    <div className="flex flex-col items-center" style={{ paddingTop: 26 }}>
      <ApplePayMark height={20} />
      <span style={{ marginTop: 34, fontSize: 16, color: palette.secondary }}>Pay {merchant}</span>
      {amount && (
        <span
          data-testid="apple-pay-amount"
          style={{
            marginTop: 1,
            fontSize: 34,
            fontWeight: 600,
            letterSpacing: -0.6,
            lineHeight: "40px",
          }}
        >
          {amount}
        </span>
      )}
    </div>
  </>
);

const Strip = ({ palette, children }: React.PropsWithChildren<{ palette: IosPalette }>) => (
  <div
    role="status"
    className="flex items-center justify-center gap-2"
    style={{ height: 50, background: palette.strip, fontSize: 16 }}
  >
    {children}
  </div>
);

export const ApplePaySheet = ({
  sheet,
  theme = "light",
  merchant = "Your App",
  failing = false,
  onBackdrop,
  onSettle,
}: {
  sheet: PurchaseSheet;
  theme?: "light" | "dark";
  merchant?: string;
  failing?: boolean;
  onBackdrop?: (outcome: PurchaseOutcome | null) => void;
  onSettle: (outcome: PurchaseOutcome) => void;
}) => {
  const palette = IOS_PALETTE[theme];
  const quote = React.useMemo(() => quoteFor(sheet.product), [sheet.product]);
  const lines = applePayLines(quote);
  const [step, setStep] = React.useState<ApplePayStep>("ready");
  const timeline = useTimeline();
  React.useEffect(() => onBackdrop?.(BACKDROP[step]), [onBackdrop, step]);

  const pay = () => {
    setStep("processing");
    timeline.run(
      failing
        ? [
            [APPLE_PAY_TIMING.processing + APPLE_PAY_TIMING.finishing, () => setStep("failed")],
            [APPLE_PAY_TIMING.failed, () => onSettle("failed")],
          ]
        : [
            [APPLE_PAY_TIMING.processing, () => setStep("finishing")],
            [APPLE_PAY_TIMING.finishing, () => setStep("done")],
            [APPLE_PAY_TIMING.done, () => onSettle("completed")],
          ],
    );
  };
  const close = () => onSettle(step === "failed" ? "failed" : "abandoned");
  const compact = step === "processing" || step === "finishing" || step === "done";

  return (
    <IosPanel label="Apple Pay" palette={palette}>
      <div data-step={step} data-testid="apple-pay-sheet" className="relative flex flex-col">
        <Header
          palette={palette}
          merchant={merchant}
          amount={quote.today}
          closable={step === "ready" || step === "failed"}
          onClose={close}
        />
        {compact ? (
          <div className="flex justify-center" style={{ paddingTop: 15, paddingBottom: 26 }}>
            <Card width={219} height={138} last />
          </div>
        ) : (
          <>
            <div style={{ marginTop: 22 }}>
              <CardStack />
            </div>
            <div className="flex justify-center" style={{ marginTop: 26 }}>
              <span
                className="rounded-full"
                style={{
                  padding: "3px 14px",
                  background: palette.pill,
                  color: palette.secondary,
                  fontSize: 14,
                  fontWeight: 500,
                }}
              >
                Other Cards &amp; Payment Options
              </span>
            </div>
            <div
              className="flex items-center"
              style={{
                margin: "21px 7px 0",
                height: 70,
                padding: "0 22px",
                gap: 15,
                borderRadius: 22,
                background: palette.row,
              }}
            >
              <WalletCardGlyph />
              <div className="flex flex-col" style={{ lineHeight: "21px" }}>
                <span style={{ fontSize: 15, color: palette.secondary }}>
                  Simulated Card - Visa
                </span>
                {quote.today && <span style={{ fontSize: 17 }}>Pay {quote.today}</span>}
              </div>
            </div>
            <div style={{ margin: "18px 31px 0", fontSize: 16, color: palette.secondary }}>
              {lines.map((line) => (
                <div
                  key={line.label}
                  className="flex justify-between"
                  style={{ height: 33, alignItems: "center" }}
                >
                  <span>{line.label}</span>
                  <span>{line.value}</span>
                </div>
              ))}
              {quote.today && (
                <div
                  className="flex justify-between font-semibold"
                  style={{
                    marginTop: 6,
                    paddingTop: 10,
                    height: 40,
                    borderTop: `0.5px solid ${palette.separator}`,
                    fontSize: 17,
                  }}
                >
                  <span>Total</span>
                  <span>{quote.today}</span>
                </div>
              )}
            </div>
            {step === "failed" ? (
              <div style={{ marginTop: 10 }}>
                <Strip palette={palette}>
                  <span style={{ color: palette.red }}>
                    <SheetAlertGlyph />
                  </span>
                  <span style={{ color: palette.secondary, fontWeight: 500 }}>Payment Failed</span>
                </Strip>
              </div>
            ) : (
              <div className="flex justify-center" style={{ marginTop: 22, marginBottom: 18 }}>
                <button
                  type="button"
                  onClick={pay}
                  className="rounded-full text-white"
                  style={{
                    width: 194,
                    height: 40,
                    background: palette.blue,
                    fontSize: 17,
                    fontWeight: 500,
                    cursor: "pointer",
                  }}
                >
                  Pay with Passcode
                </button>
              </div>
            )}
          </>
        )}
        {compact && (
          <Strip palette={palette}>
            {step === "done" ? (
              <>
                <span style={{ color: palette.blue }}>
                  <SheetCheckGlyph />
                </span>
                <span>Done</span>
              </>
            ) : (
              <>
                <span style={{ color: palette.secondary }}>
                  <IosSpokes />
                </span>
                <span>{step === "processing" ? "Processing Payment" : "Processing"}</span>
              </>
            )}
          </Strip>
        )}
      </div>
    </IosPanel>
  );
};
