import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import { ApplePayMark, SheetAlertGlyph, SheetCheckGlyph, WalletCardGlyph } from "../icons";
import {
  IOS_PALETTE,
  IosButton,
  IosCloseButton,
  IosPanel,
  IosSpokes,
  type IosPalette,
} from "./ios";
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

type CardFinish = { from: string; mid: string; to: string; light: string; glow: string };

const CARD_FINISH = {
  navy: {
    from: "#1e3a9c",
    mid: "#142670",
    to: "#0d1849",
    light: "rgba(120, 150, 255, 0.16)",
    glow: "rgba(27, 53, 144, 0.32)",
  },
  blue: {
    from: "#2a9ad9",
    mid: "#1a78b8",
    to: "#115991",
    light: "rgba(160, 225, 255, 0.18)",
    glow: "rgba(18, 94, 152, 0.24)",
  },
  red: {
    from: "#c93d29",
    mid: "#a72a1b",
    to: "#7d1810",
    light: "rgba(255, 170, 140, 0.16)",
    glow: "rgba(132, 26, 17, 0.24)",
  },
} as const satisfies Record<string, CardFinish>;

const svgLayer = (svg: string): string => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

const CARD_GRAIN = svgLayer(
  '<svg xmlns="http://www.w3.org/2000/svg" width="140" height="140"><filter id="g"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.6 0"/></filter><rect width="140" height="140" filter="url(#g)"/></svg>',
);

const CARD_GUILLOCHE = svgLayer(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" preserveAspectRatio="none"><g fill="none" stroke="white" stroke-width="0.45">${Array.from(
    { length: 26 },
    (_, ring) =>
      `<ellipse cx="350" cy="250" rx="${70 + ring * 11}" ry="${52 + ring * 9}" transform="rotate(${ring * 1.6} 350 250)"/>`,
  ).join("")}${Array.from(
    { length: 18 },
    (_, ring) =>
      `<ellipse cx="-40" cy="-60" rx="${90 + ring * 12}" ry="${60 + ring * 10}" transform="rotate(${-ring * 2.2} -40 -60)"/>`,
  ).join("")}</g></svg>`,
);

const cardBase = (finish: CardFinish): string =>
  [
    `radial-gradient(80% 105% at 0% 0%, ${finish.light}, rgba(255, 255, 255, 0) 58%)`,
    "radial-gradient(70% 90% at 100% 100%, rgba(0, 0, 0, 0.26), rgba(0, 0, 0, 0) 72%)",
    `linear-gradient(128deg, ${finish.from} 0%, ${finish.mid} 48%, ${finish.to} 100%)`,
  ].join(", ");

const CARD_SPRING = "sw-pay-morph";

const Card = ({
  width,
  height,
  finish,
  radius,
  digits,
  shadow = true,
  dark = false,
}: {
  width: number;
  height: number;
  finish: CardFinish;
  radius: number;
  digits: number;
  shadow?: boolean;
  dark?: boolean;
}) => (
  <div
    data-testid="wallet-card"
    className={`${CARD_SPRING} relative overflow-hidden`}
    style={{
      width,
      height,
      borderRadius: radius,
      background: cardBase(finish),
      boxShadow: [
        "inset 0 0 0 0.5px rgba(255, 255, 255, 0.12)",
        "inset 0 0.75px 0 rgba(255, 255, 255, 0.22)",
        "inset 0 -0.75px 0 rgba(0, 0, 0, 0.18)",
        ...(shadow
          ? dark
            ? [`0 12px 28px ${finish.glow}`, "0 2px 6px rgba(0, 0, 0, 0.3)"]
            : ["0 9px 22px rgba(0, 0, 0, 0.12)", "0 1px 4px rgba(0, 0, 0, 0.08)"]
          : []),
      ].join(", "),
      isolation: "isolate",
    }}
  >
    <div
      aria-hidden="true"
      className="absolute inset-0"
      style={{
        backgroundImage: CARD_GUILLOCHE,
        backgroundSize: "100% 100%",
        opacity: 0.09,
        mixBlendMode: "soft-light",
      }}
    />
    <div
      aria-hidden="true"
      className="absolute inset-0"
      style={{
        background:
          "conic-gradient(from 210deg at var(--sw-sheen-x, 22%) var(--sw-sheen-y, 8%), rgba(255, 120, 200, 0.5), rgba(120, 200, 255, 0.5), rgba(140, 255, 200, 0.5), rgba(255, 230, 140, 0.5), rgba(255, 120, 200, 0.5))",
        opacity: 0.07,
        mixBlendMode: "color-dodge",
        maskImage:
          "radial-gradient(70% 90% at var(--sw-sheen-x, 22%) var(--sw-sheen-y, 8%), #000, transparent 75%)",
      }}
    />
    <div
      aria-hidden="true"
      className="absolute inset-0"
      style={{
        background:
          "radial-gradient(55% 75% at var(--sw-sheen-x, 22%) var(--sw-sheen-y, 8%), rgba(255, 255, 255, 0.1), rgba(255, 255, 255, 0) 70%)",
        mixBlendMode: "soft-light",
      }}
    />
    <div
      aria-hidden="true"
      className="absolute inset-0"
      style={{ backgroundImage: CARD_GRAIN, opacity: 0.06, mixBlendMode: "overlay" }}
    />
    <span
      className={`${CARD_SPRING} absolute font-semibold text-white`}
      style={{
        left: Math.round(width * 0.068),
        bottom: Math.round(height * 0.055),
        fontSize: digits,
        letterSpacing: digits * 0.02,
        textShadow: "0 0.5px 1px rgba(0, 0, 0, 0.25)",
        transitionProperty: "left, bottom, font-size",
      }}
    >
      •••• 1234
    </span>
  </div>
);

const SIDE_CARD = { width: 107, height: 67, reach: 47, tilt: 14 } as const;
const FRONT_CARD = { width: 161, height: 101, radius: 7, digits: 12 } as const;
const CHOSEN_CARD = { width: 219, height: 138, radius: 9, digits: 16 } as const;

const SideCard = ({
  side,
  finish,
  hidden,
}: {
  side: "left" | "right";
  finish: CardFinish;
  hidden: boolean;
}) => (
  <div
    className={`${CARD_SPRING} absolute`}
    style={{
      top: "50%",
      [side]: `calc(50% - ${FRONT_CARD.width / 2 + SIDE_CARD.reach}px)`,
      marginTop: -SIDE_CARD.height / 2,
      opacity: hidden ? 0 : 1,
      transform: `perspective(260px) rotateY(${side === "left" ? SIDE_CARD.tilt : -SIDE_CARD.tilt}deg)${hidden ? ` translateX(${side === "left" ? 40 : -40}px) scale(0.9)` : ""}`,
      transformOrigin: side === "left" ? "left center" : "right center",
    }}
  >
    <Card
      width={SIDE_CARD.width}
      height={SIDE_CARD.height}
      finish={finish}
      radius={4}
      digits={8}
      shadow={false}
    />
  </div>
);

const followPointer = (event: React.PointerEvent<HTMLDivElement>) => {
  const box = event.currentTarget.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return;
  const x = ((event.clientX - box.left) / box.width) * 100;
  const y = ((event.clientY - box.top) / box.height) * 100;
  event.currentTarget.style.setProperty("--sw-sheen-x", `${x.toFixed(1)}%`);
  event.currentTarget.style.setProperty("--sw-sheen-y", `${y.toFixed(1)}%`);
};

const restPointer = (event: React.PointerEvent<HTMLDivElement>) => {
  event.currentTarget.style.removeProperty("--sw-sheen-x");
  event.currentTarget.style.removeProperty("--sw-sheen-y");
};

const CardStack = ({ chosen, dark }: { chosen: boolean; dark: boolean }) => {
  const front = chosen ? CHOSEN_CARD : FRONT_CARD;
  return (
    <div
      data-testid="card-stack"
      className={`${CARD_SPRING} relative flex items-center justify-center`}
      style={{ height: front.height }}
      onPointerMove={followPointer}
      onPointerLeave={restPointer}
    >
      <SideCard side="left" finish={CARD_FINISH.blue} hidden={chosen} />
      <SideCard side="right" finish={CARD_FINISH.red} hidden={chosen} />
      <div className="relative">
        <Card
          width={front.width}
          height={front.height}
          finish={CARD_FINISH.navy}
          radius={front.radius}
          digits={front.digits}
          dark={dark}
        />
      </div>
    </div>
  );
};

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
    <IosPanel
      label="Apple Pay"
      palette={palette}
      screenRadius={screenRadius}
      footer={
        compact ? (
          <Strip palette={palette}>
            {step === "done" ? (
              <span key="done" className="sw-pay-swap flex items-center gap-2">
                <span style={{ color: palette.blue }}>
                  <SheetCheckGlyph />
                </span>
                <span>Done</span>
              </span>
            ) : (
              <span key={step} className="sw-pay-swap flex items-center gap-2">
                <span style={{ color: palette.secondary }}>
                  <IosSpokes />
                </span>
                <span>{step === "processing" ? "Processing Payment" : "Processing"}</span>
              </span>
            )}
          </Strip>
        ) : undefined
      }
    >
      <div data-step={step} data-testid="apple-pay-sheet" className="relative flex flex-col">
        <Header
          palette={palette}
          merchant={merchant}
          amount={quote.today}
          closable={step === "ready" || step === "failed"}
          onClose={close}
        />
        <div className={CARD_SPRING} style={{ marginTop: compact ? 15 : 29 }}>
          <CardStack chosen={compact} dark={theme === "dark"} />
        </div>
        {compact ? (
          <div style={{ height: 26 + 50 }} />
        ) : (
          <div key={step === "failed" ? "failed" : "ready"} className="sw-pay-swap flex flex-col">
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
                <IosButton palette={palette} width={194} height={41} onClick={pay}>
                  Pay with Passcode
                </IosButton>
              </div>
            )}
          </div>
        )}
      </div>
    </IosPanel>
  );
};
