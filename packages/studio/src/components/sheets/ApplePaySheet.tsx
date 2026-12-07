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

type CardFinish = { from: string; to: string; glow: string };

const CARD_FINISH = {
  navy: { from: "#1d3797", to: "#0e1a52", glow: "rgba(27, 53, 144, 0.32)" },
  blue: { from: "#2192d4", to: "#125e98", glow: "rgba(18, 94, 152, 0.24)" },
  red: { from: "#c23826", to: "#841a11", glow: "rgba(132, 26, 17, 0.24)" },
} as const satisfies Record<string, CardFinish>;

const CARD_GRAIN = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><filter id="g"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.55 0"/></filter><rect width="120" height="120" filter="url(#g)"/></svg>',
)}")`;

const cardSurface = (finish: CardFinish): string =>
  [
    "radial-gradient(120% 90% at 8% 0%, rgba(255, 255, 255, 0.16), rgba(255, 255, 255, 0) 55%)",
    "linear-gradient(115deg, rgba(255, 255, 255, 0) 38%, rgba(255, 255, 255, 0.09) 50%, rgba(255, 255, 255, 0) 62%)",
    "radial-gradient(90% 70% at 100% 100%, rgba(0, 0, 0, 0.22), rgba(0, 0, 0, 0) 70%)",
    `linear-gradient(135deg, ${finish.from} 0%, ${finish.to} 100%)`,
  ].join(", ");

const Card = ({
  width,
  height,
  finish,
  radius,
  digits,
  shadow = true,
}: {
  width: number;
  height: number;
  finish: CardFinish;
  radius: number;
  digits: number;
  shadow?: boolean;
}) => (
  <div
    className="relative overflow-hidden"
    style={{
      width,
      height,
      borderRadius: radius,
      background: cardSurface(finish),
      boxShadow: [
        "inset 0 0 0 0.5px rgba(255, 255, 255, 0.14)",
        "inset 0 1px 0 rgba(255, 255, 255, 0.12)",
        ...(shadow ? [`0 10px 26px ${finish.glow}`, "0 2px 5px rgba(0, 0, 0, 0.12)"] : []),
      ].join(", "),
    }}
  >
    <div
      aria-hidden="true"
      className="absolute inset-0"
      style={{ backgroundImage: CARD_GRAIN, opacity: 0.07, mixBlendMode: "overlay" }}
    />
    <span
      className="absolute font-semibold text-white"
      style={{
        left: Math.round(width * 0.068),
        bottom: Math.round(height * 0.07),
        fontSize: digits,
        letterSpacing: digits * 0.02,
        textShadow: "0 0.5px 1px rgba(0, 0, 0, 0.25)",
      }}
    >
      •••• 1234
    </span>
  </div>
);

const SIDE_CARD = { width: 107, height: 67, reach: 47, tilt: 14 } as const;

const SideCard = ({ side, finish }: { side: "left" | "right"; finish: CardFinish }) => (
  <div
    className="absolute"
    style={{
      top: "50%",
      [side]: `calc(50% - ${80.5 + SIDE_CARD.reach}px)`,
      marginTop: -SIDE_CARD.height / 2,
      transform: `perspective(260px) rotateY(${side === "left" ? SIDE_CARD.tilt : -SIDE_CARD.tilt}deg)`,
      transformOrigin: side === "left" ? "left center" : "right center",
    }}
  >
    <Card
      width={SIDE_CARD.width}
      height={SIDE_CARD.height}
      finish={finish}
      radius={4}
      digits={9.5}
      shadow={false}
    />
  </div>
);

const CardStack = () => (
  <div className="relative flex items-center justify-center" style={{ height: 101 }}>
    <SideCard side="left" finish={CARD_FINISH.blue} />
    <SideCard side="right" finish={CARD_FINISH.red} />
    <div className="relative">
      <Card width={161} height={101} finish={CARD_FINISH.navy} radius={7} digits={14} />
    </div>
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
  screenRadius,
}: {
  sheet: PurchaseSheet;
  theme?: "light" | "dark";
  merchant?: string;
  failing?: boolean;
  onBackdrop?: (outcome: PurchaseOutcome | null) => void;
  onSettle: (outcome: PurchaseOutcome) => void;
  screenRadius?: number | undefined;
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
    <IosPanel label="Apple Pay" palette={palette} screenRadius={screenRadius}>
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
            <Card width={219} height={138} finish={CARD_FINISH.navy} radius={9} digits={17} />
          </div>
        ) : (
          <>
            <div style={{ marginTop: 29 }}>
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
            <div style={{ margin: "14px 31px 0", fontSize: 16, color: palette.secondary }}>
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
                    marginTop: 4,
                    paddingTop: 8,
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
              <div className="flex justify-center" style={{ marginTop: 43, marginBottom: 18 }}>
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
