import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import { ApplePayMark, SheetCheckGlyph } from "../icons";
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

export const DECLINE_MESSAGE = "Your card has been declined.";

export const TEST_CARDS = {
  approves: "4242 4242 4242 4242",
  declines: "4000 0000 0000 0002",
} as const;

const SHEET_PADDING = 6;
const SAFE_AREA_OFFSET = 64;
const FONT = '-apple-system, "system-ui", "Segoe UI", Roboto, "Helvetica Neue", Ubuntu, sans-serif';

const INK = "rgba(26, 26, 26, 0.9)";
const INK_SOLID = "rgb(26, 26, 26)";
const INK_LABEL = "rgba(26, 26, 26, 0.7)";
const INK_SOFT = "rgba(26, 26, 26, 0.65)";
const INK_MUTED = "rgba(26, 26, 26, 0.6)";
const HAIRLINE = "rgb(224, 224, 224)";
const STRIPE_BLUE = "rgb(0, 116, 212)";
const STRIPE_RED = "rgb(223, 27, 65)";
const STRIPE_GREEN = "rgb(51, 178, 92)";

const fieldShadow = (invalid: boolean) =>
  `${invalid ? STRIPE_RED : HAIRLINE} 0px 0px 0px 1px, rgba(0, 0, 0, 0.07) 0px 2px 4px 0px, rgba(0, 0, 0, 0.05) 0px 1px 1.5px 0px`;

const type = (size: number, weight: number, lineHeight: number, color: string) => ({
  fontSize: size,
  fontWeight: weight,
  lineHeight: `${lineHeight}px`,
  color,
});

const Label = ({ children }: React.PropsWithChildren) => (
  <div style={{ ...type(13, 500, 16.9, INK_LABEL), marginBottom: 6 }}>{children}</div>
);

const Input = ({
  value,
  radius = "6px",
  invalid = false,
  trailing,
  style,
}: {
  value: string;
  radius?: string;
  invalid?: boolean;
  trailing?: React.ReactNode;
  style?: React.CSSProperties;
}) => (
  <div
    className="relative flex items-center"
    style={{
      height: 44,
      padding: "8px 12px",
      borderRadius: radius,
      background: "#ffffff",
      boxShadow: fieldShadow(invalid),
      ...type(16, 400, 20.8, invalid ? STRIPE_RED : INK),
      fontVariantNumeric: "tabular-nums",
      ...style,
    }}
  >
    <span className="min-w-0 flex-1 truncate">{value}</span>
    {trailing}
  </div>
);

const Brand = ({ background, children }: React.PropsWithChildren<{ background: string }>) => (
  <span
    className="inline-flex items-center justify-center"
    style={{
      width: 24,
      height: 16,
      borderRadius: 2,
      background,
      color: "#ffffff",
      fontSize: 7,
      fontWeight: 800,
      fontStyle: "italic",
      letterSpacing: -0.2,
    }}
  >
    {children}
  </span>
);

const CardBrands = () => (
  <span className="flex flex-none" style={{ gap: 4 }} aria-hidden="true">
    <Brand background="#1a1f71">VISA</Brand>
    <Brand background="#252525">
      <svg width="16" height="10" viewBox="0 0 16 10">
        <circle cx="5.5" cy="5" r="4.6" fill="#eb001b" />
        <circle cx="10.5" cy="5" r="4.6" fill="#f79e1b" fillOpacity="0.9" />
      </svg>
    </Brand>
    <Brand background="#2e77bc">AMEX</Brand>
    <Brand background="#0e4c96">JCB</Brand>
  </span>
);

const CvcGlyph = () => (
  <svg width="30" height="20" viewBox="0 0 30 20" aria-hidden="true">
    <rect
      x="1"
      y="1"
      width="28"
      height="18"
      rx="3"
      fill="none"
      stroke={INK_MUTED}
      strokeWidth="1.2"
    />
    <rect x="1" y="4.5" width="28" height="3" fill={INK_MUTED} />
    <text x="15" y="16" fontSize="6.5" fontWeight="700" fill={INK_MUTED}>
      123
    </text>
  </svg>
);

const CardGlyph = () => (
  <svg width="24" height="16" viewBox="0 0 24 16" aria-hidden="true">
    <rect x="2" y="1.5" width="20" height="13" rx="2" fill={INK_SOLID} />
    <rect x="2" y="4.5" width="20" height="2.5" fill="#ffffff" />
    <rect x="4.5" y="10" width="5" height="1.6" rx="0.4" fill="#ffffff" />
  </svg>
);

const Radio = ({ checked }: { checked: boolean }) => (
  <span
    aria-hidden="true"
    className="inline-block flex-none rounded-full"
    style={{
      width: 16,
      height: 16,
      background: "#ffffff",
      boxShadow: checked
        ? "rgb(0, 0, 0) 0px 0px 0px 5px inset"
        : `${HAIRLINE} 0px 0px 0px 1px inset`,
    }}
  />
);

const Chevron = ({ up = false }: { up?: boolean }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path
      d={up ? "M2.5 7.75 6 4.25l3.5 3.5" : "M2.5 4.25 6 7.75l3.5-3.5"}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const Spinner = () => (
  <svg viewBox="0 0 26 26" width={20} height={20} aria-hidden="true" className="sw-pay-ring">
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

const Summary = ({ sheet, now }: { sheet: PurchaseSheet; now: Date | undefined }) => {
  const quote = React.useMemo(() => quoteFor(sheet.product, now), [sheet.product, now]);
  const subscription = quote.period !== undefined;
  const big = { ...type(28, 600, 36.4, INK), letterSpacing: -0.48 };
  return (
    <div style={{ paddingTop: 16 }}>
      {(quote.trial || quote.price) && (
        <div style={type(14, 500, 18.2, INK_SOFT)}>
          {subscription ? `Subscribe to ${quote.name}` : quote.name}
        </div>
      )}
      {quote.trial ? (
        <>
          <div style={{ ...big, marginTop: 1 }}>
            {quote.trial.free
              ? `${trialDays(quote.trial.days)} free`
              : `${quote.trial.price} for ${trialDays(quote.trial.days)}`}
          </div>
          {quote.price && (
            <div style={type(14, 400, 18.2, INK_MUTED)}>
              Then {quote.price}
              {quote.period ? ` per ${quote.period}` : ""}
              {quote.renewsOn ? ` starting ${longDate(quote.renewsOn)}` : ""}
            </div>
          )}
        </>
      ) : (
        <div className="flex items-center" style={{ marginTop: 1, gap: 8 }}>
          <span style={big}>{quote.price ?? quote.name}</span>
          {quote.price && quote.period && (
            <span style={{ ...type(14, 500, 15, INK_MUTED) }}>
              per
              <br />
              {quote.period}
            </span>
          )}
        </div>
      )}
      <div
        className="inline-flex items-center"
        style={{
          marginTop: 11,
          height: 40,
          padding: 12,
          gap: 8,
          borderRadius: 6,
          background: "rgba(26, 26, 26, 0.05)",
          ...type(14, 500, 16.1, "rgb(0, 0, 0)"),
        }}
      >
        View details
        <Chevron />
      </div>
    </div>
  );
};

const Compact = ({
  sheet,
  now,
  busy,
  onApplePay,
  onOtherWay,
}: {
  sheet: PurchaseSheet;
  now: Date | undefined;
  busy: boolean;
  onApplePay: () => void;
  onOtherWay: () => void;
}) => {
  const quote = React.useMemo(() => quoteFor(sheet.product, now), [sheet.product, now]);
  const subscription = quote.period !== undefined;
  const big = { ...type(28, 600, 36.4, INK_SOLID), letterSpacing: -0.48 };
  return (
    <div data-testid="embedded-wallet" className="flex flex-col" style={{ padding: "0 24px" }}>
      <div className="flex flex-col items-center text-center" style={{ paddingTop: 12 }}>
        {(quote.trial || quote.price) && (
          <div style={type(16, 400, 20.8, INK_SOFT)}>
            {quote.trial
              ? `Try ${quote.name}`
              : subscription
                ? `Subscribe to ${quote.name}`
                : quote.name}
          </div>
        )}
        {quote.trial ? (
          <>
            <div style={{ ...big, marginTop: 4 }}>
              {quote.trial.free
                ? `${trialDays(quote.trial.days)} free`
                : `${quote.trial.price} for ${trialDays(quote.trial.days)}`}
            </div>
            {quote.price && (
              <div style={{ ...type(14, 400, 18.2, INK_MUTED), marginTop: 4 }}>
                Then <span style={{ fontWeight: 600, color: INK_SOFT }}>{quote.price}</span>
                {quote.period ? ` per ${quote.period}` : ""}
                {quote.renewsOn ? ` starting ${longDate(quote.renewsOn)}` : ""}
              </div>
            )}
          </>
        ) : (
          <div style={{ ...big, marginTop: 4 }}>
            {quote.price ?? quote.name}
            {quote.price && quote.period && (
              <span style={type(16, 500, 20.8, INK_MUTED)}> per {quote.period}</span>
            )}
          </div>
        )}
      </div>
      <button
        type="button"
        aria-label="Pay with Apple Pay"
        data-testid="express-apple-pay"
        disabled={busy}
        onClick={onApplePay}
        className="flex items-center justify-center"
        style={{
          marginTop: 32,
          height: 54,
          borderRadius: 5,
          background: "#000000",
          color: "#ffffff",
          cursor: busy ? "default" : "pointer",
        }}
      >
        <ApplePayMark height={26} />
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={onOtherWay}
        className="flex items-center justify-center"
        style={{
          marginTop: 10,
          height: 54,
          borderRadius: 5,
          background: "rgba(26, 26, 26, 0.05)",
          ...type(16, 400, 20.8, INK_SOLID),
          cursor: busy ? "default" : "pointer",
        }}
      >
        Pay another way
      </button>
      <Footer style={{ marginTop: 22, paddingBottom: 18 }} />
    </div>
  );
};

const Footer = ({ style }: { style?: React.CSSProperties }) => (
  <div
    className="flex items-center justify-center"
    style={{ gap: 16, ...type(12, 400, 15.6, "rgba(26, 26, 26, 0.8)"), ...style }}
  >
    <span style={{ paddingRight: 16, borderRight: "1px solid rgba(26, 26, 26, 0.15)" }}>
      Powered by <span style={{ fontWeight: 700, letterSpacing: -0.2 }}>stripe</span>
    </span>
    <span>Terms</span>
    <span>Privacy</span>
  </div>
);

export const EmbeddedSheet = ({
  sheet,
  bottomInset = 0,
  cornerRadius = 54,
  appName = "Your App",
  wallet = false,
  onApplePay,
  now,
  onBackdrop,
  onSettle,
}: {
  sheet: PurchaseSheet;
  bottomInset?: number;
  cornerRadius?: number;
  appName?: string;
  wallet?: boolean;
  onApplePay?: () => void;
  now?: Date;
  onBackdrop?: (outcome: PurchaseOutcome | null) => void;
  onSettle: (outcome: PurchaseOutcome) => void;
}) => {
  const quote = React.useMemo(() => quoteFor(sheet.product, now), [sheet.product, now]);
  const [step, setStep] = React.useState<EmbeddedStep>("ready");
  const [failing, setFailing] = React.useState(false);
  const [everDeclined, setEverDeclined] = React.useState(false);
  const timeline = useTimeline();
  const declined = step === "declined";
  const dismissed: PurchaseOutcome = everDeclined ? "failed" : "abandoned";
  const backdrop = step === "ready" ? dismissed : BACKDROP[step];
  React.useEffect(() => onBackdrop?.(backdrop), [onBackdrop, backdrop]);
  const busy = step === "processing" || step === "paid";
  const subscription = quote.period !== undefined;
  const ios = sheet.platform === "iOS";
  const [expanded, setExpanded] = React.useState(!wallet);
  const applePay = onApplePay ?? (() => {});

  const switchCard = () => {
    setFailing((value) => !value);
    if (declined) setStep("ready");
  };

  const pay = () => {
    setStep("processing");
    timeline.run(
      failing
        ? [
            [
              EMBEDDED_TIMING.processing,
              () => {
                setEverDeclined(true);
                setStep("declined");
              },
            ],
          ]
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
        top: SAFE_AREA_OFFSET,
        padding: SHEET_PADDING,
        paddingBottom: ios ? SHEET_PADDING : bottomInset + SHEET_PADDING,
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
        className="flex min-h-0 flex-col overflow-hidden"
        style={{
          pointerEvents: "auto",
          maxHeight: "100%",
          borderRadius: cornerRadius - SHEET_PADDING,
          background: "#ffffff",
          color: INK,
          fontFamily: FONT,
          WebkitFontSmoothing: "antialiased",
          boxShadow: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
          padding: "24px 0",
        }}
      >
        <div className="flex justify-end" style={{ padding: "0 24px" }}>
          <button
            type="button"
            aria-label="Close"
            disabled={busy}
            onClick={() => onSettle(dismissed)}
            className="flex flex-none items-center justify-center rounded-full"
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
        {!expanded ? (
          <Compact
            sheet={sheet}
            now={now}
            busy={busy}
            onApplePay={applePay}
            onOtherWay={() => setExpanded(true)}
          />
        ) : (
          <div
            className="min-h-0 overflow-y-auto"
            style={{ padding: "0 24px", scrollbarWidth: "none", overscrollBehavior: "contain" }}
          >
            <Summary sheet={sheet} now={now} />
            <div
              style={{
                marginTop: 29,
                marginLeft: -24,
                marginRight: -24,
                padding: "16px 24px 3px",
                borderTop: `1px solid ${HAIRLINE}`,
              }}
            >
              {wallet && (
                <>
                  <button
                    type="button"
                    aria-label="Pay with Apple Pay"
                    data-testid="express-apple-pay"
                    disabled={busy}
                    onClick={applePay}
                    className="flex w-full items-center justify-center"
                    style={{
                      height: 54,
                      borderRadius: 6,
                      background: "#000000",
                      color: "#ffffff",
                      cursor: busy ? "default" : "pointer",
                    }}
                  >
                    <ApplePayMark height={24} />
                  </button>
                  <div
                    className="relative flex items-center justify-center"
                    style={{ marginTop: 17, height: 49 }}
                  >
                    <span
                      className="absolute inset-x-0"
                      style={{ top: 24, height: 1, background: "rgba(26, 26, 26, 0.1)" }}
                    />
                    <span
                      className="relative bg-white"
                      style={{ padding: "0 8px", ...type(14, 400, 18.2, INK_MUTED) }}
                    >
                      OR
                    </span>
                  </div>
                </>
              )}
              <div style={type(16, 500, 20.8, INK)}>Contact information</div>
              <div style={{ marginTop: 19 }}>
                <Label>Email</Label>
                <Input value="shopper@example.com" />
              </div>
              <div style={{ marginTop: 32, ...type(16, 500, 20.8, INK) }}>Payment method</div>
              <div
                style={{
                  marginTop: 16,
                  borderRadius: 6,
                  background: "#ffffff",
                  boxShadow: fieldShadow(false),
                }}
              >
                <div
                  className="flex items-center"
                  style={{ height: 50, padding: "0 16px", gap: 16 }}
                >
                  <Radio checked />
                  <span className="flex items-center" style={{ gap: 8 }}>
                    <CardGlyph />
                    <span style={type(14, 500, 18.2, INK_SOLID)}>Card</span>
                  </span>
                </div>
                <div style={{ padding: "3px 16px 16px" }}>
                  <Label>Card information</Label>
                  <button
                    type="button"
                    aria-label="Card number"
                    disabled={busy}
                    onClick={switchCard}
                    className="block w-full text-left"
                    style={{ cursor: busy ? "default" : "pointer" }}
                  >
                    <Input
                      value={failing ? TEST_CARDS.declines : TEST_CARDS.approves}
                      radius="6px 6px 0 0"
                      invalid={declined}
                      trailing={<CardBrands />}
                    />
                  </button>
                  <div className="flex">
                    <Input
                      value="12 / 34"
                      radius="0 0 0 6px"
                      invalid={declined}
                      style={{ flex: 1 }}
                    />
                    <Input
                      value="123"
                      radius="0 0 6px 0"
                      invalid={declined}
                      trailing={<CvcGlyph />}
                      style={{ flex: 1 }}
                    />
                  </div>
                  {declined && (
                    <div role="alert" style={{ marginTop: 6, ...type(13, 400, 16.9, STRIPE_RED) }}>
                      {DECLINE_MESSAGE}
                    </div>
                  )}
                  <div style={{ marginTop: 16 }}>
                    <Label>Cardholder name</Label>
                    <Input value="Simulated Shopper" />
                  </div>
                  <div style={{ marginTop: 16 }}>
                    <Label>Country or region</Label>
                    <Input value="United States" radius="6px 6px 0 0" trailing={<Chevron />} />
                    <Input value="94103" radius="0 0 6px 6px" />
                  </div>
                </div>
                {wallet && (
                  <div
                    className="flex items-center"
                    style={{
                      height: 51,
                      padding: "0 16px",
                      gap: 16,
                      borderTop: `1px solid ${HAIRLINE}`,
                    }}
                  >
                    <Radio checked={false} />
                    <span className="flex items-center" style={{ gap: 8 }}>
                      <span
                        className="inline-flex items-center justify-center"
                        aria-hidden="true"
                        style={{
                          width: 24,
                          height: 16,
                          borderRadius: 3,
                          boxShadow: `${INK_MUTED} 0 0 0 1px inset`,
                          color: INK_SOLID,
                        }}
                      >
                        <ApplePayMark height={8} />
                      </span>
                      <span style={type(14, 400, 18.2, INK_SOLID)}>Apple Pay</span>
                    </span>
                  </div>
                )}
              </div>
              <div
                className="flex items-start"
                style={{
                  marginTop: 37,
                  padding: 16,
                  gap: 12,
                  borderRadius: 6,
                  boxShadow: fieldShadow(false),
                }}
              >
                <span
                  aria-hidden="true"
                  className="flex-none"
                  style={{
                    marginTop: 1,
                    width: 16,
                    height: 16,
                    borderRadius: 4,
                    boxShadow: `${INK_MUTED} 0 0 0 1px inset`,
                  }}
                />
                <span className="flex flex-col" style={{ gap: 4 }}>
                  <span style={type(14, 500, 18.2, INK)}>
                    Save my information for faster checkout
                  </span>
                  <span style={type(13, 400, 16.9, INK_LABEL)}>
                    Pay securely at {appName} and everywhere{" "}
                    <span style={{ textDecoration: "underline dotted" }}>Link</span> is accepted.
                  </span>
                </span>
              </div>
              <button
                type="button"
                onClick={pay}
                disabled={busy}
                aria-label={subscription ? "Subscribe" : "Pay"}
                className="flex w-full items-center justify-center"
                style={{
                  marginTop: 26,
                  height: 54,
                  borderRadius: 6,
                  background: step === "paid" ? STRIPE_GREEN : STRIPE_BLUE,
                  ...type(16, 500, 20.8, "#ffffff"),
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
              <Footer style={{ marginTop: 20 }} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
