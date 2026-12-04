import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import { SheetCheckGlyph } from "../icons";
import { longDate, quoteFor, trialDays } from "./quote";
import { useTimeline } from "./timeline";

export type EmbeddedStep = "ready" | "processing" | "paid" | "declined";

const BACKDROP: Record<EmbeddedStep, PurchaseOutcome | null> = {
  ready: "abandoned",
  processing: null,
  paid: null,
  declined: "failed",
};

export const EMBEDDED_TIMING = { processing: 1400, paid: 900 } as const;

export const DECLINE_MESSAGE = "Your card was declined.";

const SHEET_PADDING = 6;
const STRIPE_BLUE = "#0074d4";
const STRIPE_RED = "#df1b41";
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

const Field = ({ label, children }: React.PropsWithChildren<{ label: string }>) => (
  <div className="flex flex-col" style={{ gap: 6 }}>
    <span style={{ fontSize: 13, fontWeight: 500, color: "#30313d" }}>{label}</span>
    {children}
  </div>
);

const Box = ({
  value,
  invalid = false,
  radius = "6px",
  style,
}: {
  value: string;
  invalid?: boolean;
  radius?: string;
  style?: React.CSSProperties;
}) => (
  <div
    style={{
      padding: "10px 12px",
      fontSize: 15,
      color: "#30313d",
      background: "#ffffff",
      borderWidth: 1,
      borderStyle: "solid",
      borderColor: invalid ? STRIPE_RED : "#e0e0e6",
      borderRadius: radius,
      boxShadow: "0 1px 1px rgba(0, 0, 0, 0.03), 0 3px 6px rgba(0, 0, 0, 0.02)",
      ...style,
    }}
  >
    {value}
  </div>
);

const Spinner = () => (
  <svg viewBox="0 0 26 26" width={18} height={18} aria-hidden="true" className="sw-pay-ring">
    <circle
      cx="13"
      cy="13"
      r="10"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeDasharray="44 20"
      strokeLinecap="round"
      fill="none"
    />
  </svg>
);

export const EmbeddedSheet = ({
  sheet,
  failing = false,
  bottomInset = 0,
  cornerRadius = 44,
  now,
  onBackdrop,
  onSettle,
}: {
  sheet: PurchaseSheet;
  failing?: boolean;
  bottomInset?: number;
  cornerRadius?: number;
  now?: Date;
  onBackdrop?: (outcome: PurchaseOutcome | null) => void;
  onSettle: (outcome: PurchaseOutcome) => void;
}) => {
  const quote = React.useMemo(() => quoteFor(sheet.product, now), [sheet.product, now]);
  const [step, setStep] = React.useState<EmbeddedStep>("ready");
  const timeline = useTimeline();
  React.useEffect(() => onBackdrop?.(BACKDROP[step]), [onBackdrop, step]);
  const declined = step === "declined";
  const busy = step === "processing" || step === "paid";
  const subscription = quote.period !== undefined;

  const pay = () => {
    setStep("processing");
    timeline.run(
      failing
        ? [[EMBEDDED_TIMING.processing, () => setStep("declined")]]
        : [
            [EMBEDDED_TIMING.processing, () => setStep("paid")],
            [EMBEDDED_TIMING.paid, () => onSettle("completed")],
          ],
    );
  };

  return (
    <div
      className="sw-pay-sheet absolute inset-x-0 bottom-0 flex flex-col"
      style={{
        top: 56,
        padding: SHEET_PADDING,
        paddingBottom: sheet.platform === "Android" ? bottomInset + SHEET_PADDING : SHEET_PADDING,
        justifyContent: "flex-end",
        pointerEvents: "none",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Checkout"
        data-testid="embedded-sheet"
        data-step={step}
        className="flex min-h-0 flex-col"
        style={{
          pointerEvents: "auto",
          borderRadius: cornerRadius - SHEET_PADDING,
          background: "#ffffff",
          color: "#30313d",
          fontFamily: FONT,
          boxShadow: "0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1)",
          padding: "24px 0",
        }}
      >
        <div style={{ padding: "0 24px" }}>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={() => onSettle(declined ? "failed" : "abandoned")}
            className="flex items-center justify-center rounded-full"
            style={{
              width: 32,
              height: 32,
              background: "#f3f4f6",
              cursor: busy ? "default" : "pointer",
            }}
          >
            <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M12 4L4 12M4 4L12 12"
                stroke="#6b7280"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
        <div
          className="flex min-h-0 flex-col overflow-y-auto"
          style={{ padding: "16px 24px 0", gap: 18, scrollbarWidth: "none" }}
        >
          <div className="flex flex-col" style={{ gap: 4 }}>
            <span style={{ fontSize: 15, color: "#6d6e78" }}>
              {subscription ? `Subscribe to ${quote.name}` : quote.name}
            </span>
            {quote.trial ? (
              <>
                <span style={{ fontSize: 30, fontWeight: 600, letterSpacing: -0.3 }}>
                  {quote.trial.free
                    ? `${trialDays(quote.trial.days)} free`
                    : `${quote.trial.price} for ${trialDays(quote.trial.days)}`}
                </span>
                {quote.price && (
                  <span style={{ fontSize: 14, color: "#6d6e78" }}>
                    Then {quote.price}
                    {quote.period ? ` per ${quote.period}` : ""}
                    {quote.renewsOn ? ` starting ${longDate(quote.renewsOn)}` : ""}
                  </span>
                )}
              </>
            ) : (
              <span className="flex items-baseline" style={{ gap: 6 }}>
                <span style={{ fontSize: 30, fontWeight: 600, letterSpacing: -0.3 }}>
                  {quote.price ?? quote.name}
                </span>
                {quote.price && quote.period && (
                  <span style={{ fontSize: 14, color: "#6d6e78", lineHeight: "16px" }}>
                    per
                    <br />
                    {quote.period}
                  </span>
                )}
              </span>
            )}
          </div>
          <Field label="Email">
            <Box value="shopper@example.com" />
          </Field>
          <Field label="Card information">
            <div className="flex flex-col">
              <Box
                value="4242 4242 4242 4242"
                invalid={declined}
                radius="6px 6px 0 0"
                style={{ borderBottomWidth: 0 }}
              />
              <div className="flex">
                <Box
                  value="12 / 34"
                  invalid={declined}
                  radius="0 0 0 6px"
                  style={{ flex: 1, borderRightWidth: 0 }}
                />
                <Box value="123" invalid={declined} radius="0 0 6px 0" style={{ flex: 1 }} />
              </div>
            </div>
            {declined && (
              <span role="alert" style={{ fontSize: 13, color: STRIPE_RED }}>
                {DECLINE_MESSAGE}
              </span>
            )}
          </Field>
          <Field label="Cardholder name">
            <Box value="Simulated Shopper" />
          </Field>
          <Field label="Country or region">
            <Box value="United States" />
          </Field>
          <button
            type="button"
            onClick={pay}
            disabled={busy}
            aria-label={subscription ? "Subscribe" : "Pay"}
            className="flex items-center justify-center text-white"
            style={{
              height: 44,
              borderRadius: 6,
              background: step === "paid" ? "#1aae5c" : STRIPE_BLUE,
              fontSize: 16,
              fontWeight: 600,
              cursor: busy ? "default" : "pointer",
              transition: "background 200ms ease",
            }}
          >
            {step === "processing" ? (
              <span role="status" aria-label="Processing" className="flex">
                <Spinner />
              </span>
            ) : step === "paid" ? (
              <span role="status" aria-label="Paid" className="flex">
                <SheetCheckGlyph />
              </span>
            ) : subscription ? (
              "Subscribe"
            ) : (
              "Pay"
            )}
          </button>
          <span className="text-center" style={{ fontSize: 12, color: "#87909f" }}>
            Powered by <span style={{ fontWeight: 700 }}>stripe</span>
          </span>
        </div>
      </div>
    </div>
  );
};
