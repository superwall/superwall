import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import { AppIcon } from "./AppStoreSheet";
import { GooglePlayIcon, SheetAlertGlyph, SheetCheckGlyph } from "../icons";
import { quoteFor, trialLength } from "./quote";
import { useTimeline } from "./timeline";

export type PlayStoreStep = "ready" | "processing" | "paid" | "failed";

const BACKDROP: Record<PlayStoreStep, PurchaseOutcome | null> = {
  ready: "abandoned",
  processing: null,
  paid: null,
  failed: "failed",
};

export const PLAY_STORE_TIMING = { processing: 1300, paid: 1000 } as const;

type PlayPalette = {
  surface: string;
  label: string;
  secondary: string;
  divider: string;
  button: string;
  buttonLabel: string;
  error: string;
};

const PLAY_PALETTE: Record<"light" | "dark", PlayPalette> = {
  light: {
    surface: "#ffffff",
    label: "#1f1f1f",
    secondary: "#444746",
    divider: "#e1e3e1",
    button: "#01875f",
    buttonLabel: "#ffffff",
    error: "#b3261e",
  },
  dark: {
    surface: "#1f1f1f",
    label: "#e3e3e3",
    secondary: "#c4c7c5",
    divider: "#444746",
    button: "#5bc395",
    buttonLabel: "#00391f",
    error: "#f2b8b5",
  },
};

const FONT = '"Google Sans", Roboto, "Helvetica Neue", Arial, sans-serif';

const shortDate = (date: Date): string =>
  date.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });

const Spinner = ({ color }: { color: string }) => (
  <svg viewBox="0 0 48 48" width={44} height={44} aria-hidden="true" className="sw-pay-ring">
    <circle
      cx="24"
      cy="24"
      r="19"
      stroke={color}
      strokeWidth="4"
      strokeDasharray="90 40"
      strokeLinecap="round"
      fill="none"
    />
  </svg>
);

export const PlayStoreSheet = ({
  sheet,
  theme = "light",
  appName = "Your App",
  appIcon,
  bottomInset = 0,
  now,
  onBackdrop,
  onSettle,
}: {
  sheet: PurchaseSheet;
  theme?: "light" | "dark";
  appName?: string;
  appIcon?: string;
  bottomInset?: number;
  now?: Date;
  onBackdrop?: (outcome: PurchaseOutcome | null) => void;
  onSettle: (outcome: PurchaseOutcome) => void;
}) => {
  const palette = PLAY_PALETTE[theme];
  const quote = React.useMemo(() => quoteFor(sheet.product, now), [sheet.product, now]);
  const subscription = quote.period !== undefined;
  const [step, setStep] = React.useState<PlayStoreStep>("ready");
  const [failing, setFailing] = React.useState(false);
  const timeline = useTimeline();
  React.useEffect(() => onBackdrop?.(BACKDROP[step]), [onBackdrop, step]);

  const buy = () => {
    setStep("processing");
    timeline.run(
      failing
        ? [[PLAY_STORE_TIMING.processing, () => setStep("failed")]]
        : [
            [PLAY_STORE_TIMING.processing, () => setStep("paid")],
            [PLAY_STORE_TIMING.paid, () => onSettle("completed")],
          ],
    );
  };

  const regular =
    quote.price === undefined
      ? undefined
      : quote.period === undefined
        ? quote.price
        : `${quote.price}/${quote.period}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Google Play"
      data-testid="play-store-sheet"
      data-step={step}
      className="sw-pay-sheet relative flex flex-col"
      style={{
        borderRadius: "28px 28px 0 0",
        background: palette.surface,
        color: palette.label,
        fontFamily: FONT,
        paddingBottom: bottomInset + 16,
      }}
    >
      <div className="flex justify-center" style={{ paddingTop: 10 }}>
        <span
          style={{ width: 32, height: 4, borderRadius: 2, background: palette.divider }}
          aria-hidden="true"
        />
      </div>
      <div
        className="flex items-center"
        style={{ gap: 8, padding: "14px 24px 14px", borderBottom: `1px solid ${palette.divider}` }}
      >
        <GooglePlayIcon className="size-4" />
        <span style={{ fontSize: 15, fontWeight: 500 }}>Google Play</span>
        <span className="ml-auto" style={{ fontSize: 13, color: palette.secondary }}>
          tester@example.com
        </span>
      </div>
      {step === "processing" ? (
        <div
          className="flex justify-center"
          role="status"
          aria-label="Processing"
          style={{ padding: "72px 0" }}
        >
          <Spinner color={palette.button} />
        </div>
      ) : step === "paid" ? (
        <div
          className="flex flex-col items-center"
          role="status"
          aria-label="Payment successful"
          style={{ padding: "52px 0 56px", gap: 16 }}
        >
          <span
            className="flex items-center justify-center rounded-full"
            style={{
              width: 56,
              height: 56,
              background: palette.button,
              color: palette.buttonLabel,
            }}
          >
            <SheetCheckGlyph size={28} />
          </span>
          <span style={{ fontSize: 18 }}>Payment successful</span>
        </div>
      ) : step === "failed" ? (
        <div className="flex flex-col" style={{ padding: "28px 24px 0", gap: 12 }}>
          <span className="flex items-center" style={{ gap: 10, color: palette.error }}>
            <SheetAlertGlyph size={22} />
            <span style={{ fontSize: 18, color: palette.label }}>Error</span>
          </span>
          <span role="alert" style={{ fontSize: 15, color: palette.secondary }}>
            Your transaction cannot be completed.
          </span>
          <div className="flex justify-end" style={{ paddingTop: 12 }}>
            <button
              type="button"
              onClick={() => onSettle("failed")}
              style={{
                padding: "10px 16px",
                fontSize: 15,
                fontWeight: 500,
                color: palette.button,
                cursor: "pointer",
              }}
            >
              OK
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col" style={{ padding: "20px 24px 0", gap: 16 }}>
          <div className="flex items-center" style={{ gap: 14 }}>
            <AppIcon src={appIcon} size={40} radius={9} glow={false} />
            <div className="flex flex-col" style={{ gap: 2 }}>
              <span style={{ fontSize: 18 }}>{quote.name}</span>
              <span style={{ fontSize: 14, color: palette.secondary }}>{appName}</span>
            </div>
          </div>
          <div className="flex flex-col" style={{ gap: 4 }}>
            {quote.trial && (
              <span style={{ fontSize: 15 }}>
                {quote.trial.free
                  ? `${trialLength(quote.trial.days)} free trial`
                  : `${quote.trial.price} for ${trialLength(quote.trial.days)}`}
              </span>
            )}
            {regular && (
              <span
                style={{
                  fontSize: quote.trial ? 14 : 15,
                  color: quote.trial ? palette.secondary : palette.label,
                }}
              >
                {quote.trial && quote.renewsOn
                  ? `Then ${regular} starting ${shortDate(quote.renewsOn)}`
                  : regular}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label="Payment method"
            onClick={() => setFailing((value) => !value)}
            className="flex items-center text-left"
            style={{
              gap: 12,
              padding: "12px 0",
              borderTop: `1px solid ${palette.divider}`,
              borderBottom: `1px solid ${palette.divider}`,
              cursor: "pointer",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 32,
                height: 22,
                borderRadius: 4,
                background: "linear-gradient(135deg, #5f6368, #3c4043)",
              }}
            />
            <span style={{ fontSize: 15 }}>
              {failing ? "Test card, always declines" : "Test card, always approves"}
            </span>
            <svg
              className="ml-auto"
              width="20"
              height="20"
              viewBox="0 0 20 20"
              aria-hidden="true"
              style={{ color: palette.secondary }}
            >
              <path
                d="M7.5 4.5 13 10l-5.5 5.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {subscription && (
            <span style={{ fontSize: 12, color: palette.secondary }}>
              Cancel anytime in Subscriptions on Google Play.
            </span>
          )}
          <button
            type="button"
            onClick={buy}
            className="rounded-full"
            style={{
              height: 48,
              background: palette.button,
              color: palette.buttonLabel,
              fontSize: 15,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            {subscription ? "Subscribe" : "Buy"}
          </button>
        </div>
      )}
    </div>
  );
};
