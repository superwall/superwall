import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import {
  IOS_PALETTE,
  iosType,
  IosButton,
  IosCloseButton,
  IosPanel,
  IosRing,
  type IosPalette,
} from "./ios";
import { longDate, quoteFor, recurring, trialDays, trialLength } from "./quote";
import { IosPurchasedAlert } from "./PurchasedAlert";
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
    <span style={{ ...iosType(17), fontWeight: 600, lineHeight: "22px" }}>{title}</span>
    <span style={{ ...iosType(13), color: palette.secondary, lineHeight: "17px" }}>{detail}</span>
  </div>
);

const ICON_GRID_LINE = "rgba(60,60,67,0.22)";

const IconGrid = () => (
  <svg
    viewBox="0 0 100 100"
    className="absolute inset-0 size-full"
    fill="none"
    stroke={ICON_GRID_LINE}
    strokeWidth={0.8}
    aria-hidden
  >
    <path d="M0 0L100 100M100 0L0 100M50 0V100M0 50H100" />
    <path d="M27.5 0V100M72.5 0V100M0 27.5H100M0 72.5H100" />
    <rect x={9.5} y={9.5} width={81} height={81} rx={18} />
    <rect x={18.5} y={9.5} width={63} height={81} />
    <rect x={9.5} y={18.5} width={81} height={63} />
    <circle cx={50} cy={50} r={36.5} />
    <circle cx={50} cy={50} r={22.5} />
    <circle cx={50} cy={50} r={13.5} />
  </svg>
);

export const APP_ICON_SIZE = 76;
const APP_ICON_RADIUS = 17;

export const AppIcon = ({
  src,
  size,
  radius,
  glow,
}: {
  src: string | undefined;
  size: number;
  radius: number;
  glow: boolean;
}) => {
  const [failed, setFailed] = React.useState(false);
  const shown = failed ? undefined : src;
  return (
    <span
      data-testid="app-icon"
      className="relative block shrink-0"
      style={{ width: size, height: size }}
    >
      {shown !== undefined && glow && (
        <img
          src={shown}
          alt=""
          aria-hidden
          className="absolute inset-0 size-full object-cover"
          style={{
            borderRadius: radius,
            filter: `blur(${Math.round(size / 7)}px)`,
            opacity: 0.55,
            transform: `translateY(${Math.round(size / 15)}px)`,
          }}
        />
      )}
      {shown === undefined ? (
        <span
          data-testid="app-icon-grid"
          className="absolute inset-0 overflow-hidden"
          style={{
            borderRadius: radius,
            background: "linear-gradient(180deg, #fdfdfd 0%, #ececf0 100%)",
            boxShadow: glow
              ? "inset 0 0 0 1px rgba(0,0,0,0.08), 0 4px 12px rgba(0,0,0,0.12)"
              : "inset 0 0 0 1px rgba(0,0,0,0.08)",
          }}
        >
          <IconGrid />
        </span>
      ) : (
        <img
          src={shown}
          alt=""
          onError={() => setFailed(true)}
          className="absolute inset-0 size-full object-cover"
          style={{ borderRadius: radius }}
        />
      )}
    </span>
  );
};

export const AppStoreSheet = ({
  sheet,
  theme = "light",
  appName = "Your App",
  appIcon,
  onBackdrop,
  now,
  onSettle,
  screenRadius,
}: {
  sheet: PurchaseSheet;
  theme?: "light" | "dark";
  appName?: string;
  appIcon?: string;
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
    timeline.run([[APP_STORE_TIMING.processing, () => setStep("purchased")]]);
  };

  if (step === "purchased") {
    return <IosPurchasedAlert palette={palette} sandbox onOk={() => onSettle("completed")} />;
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
          <span style={{ ...iosType(20), fontWeight: 600, lineHeight: "26px" }}>App Store</span>
          <span style={{ marginTop: 32 }}>
            <AppIcon src={appIcon} size={APP_ICON_SIZE} radius={APP_ICON_RADIUS} glow />
          </span>
          <span style={{ marginTop: 10, ...iosType(20), fontWeight: 600, lineHeight: "26px" }}>
            {quote.name}
          </span>
          <span style={{ ...iosType(17), color: palette.secondary, lineHeight: "22px" }}>
            {appName}
          </span>
          {subscription && (
            <span style={{ ...iosType(17), color: palette.secondary, lineHeight: "22px" }}>
              Subscription
            </span>
          )}
        </div>
        {step === "processing" ? (
          <div
            key="processing"
            className="sw-pay-swap flex justify-center"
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
                  ...iosType(13),
                  lineHeight: "17px",
                }}
              >
                {TESTING_NOTE}
              </div>
            </div>
            <div className="flex justify-center" style={{ margin: "66px 0 32px" }}>
              <IosButton palette={palette} minWidth={122} height={44} onClick={buy}>
                {subscription ? "Subscribe" : "Buy"}
              </IosButton>
            </div>
          </>
        )}
      </div>
    </IosPanel>
  );
};
