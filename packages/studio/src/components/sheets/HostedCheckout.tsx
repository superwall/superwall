import type { PurchaseOutcome } from "@superwall/host";
import * as React from "react";
import type { PurchaseSheet } from "../../lib/purchaseSheet";
import { ApplePayMark } from "../icons";
import { SAFARI_LOAD_MS, SafariScreen, useLoaded } from "../preview/SafariBar";
import { CardForm, Summary, useStripePay } from "./EmbeddedSheet";

export const STRIPE_CHECKOUT_HOST = "stripe.com";

const FONT = '-apple-system, "system-ui", "Segoe UI", Roboto, "Helvetica Neue", Ubuntu, sans-serif';
const INK = "rgba(26, 26, 26, 0.9)";

const BackArrow = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M14 8H2.5M7 3 2 8l5 5"
      stroke="rgba(26, 26, 26, 0.6)"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * Stripe's hosted checkout, which the SDK opens in Safari for a Stripe
 * product bought inside an iOS app. The app slides away, Safari slides in and
 * loads the page; the status bar's breadcrumb or the page's back arrow go back.
 */
export const HostedCheckout = ({
  sheet,
  onSettle,
  closing = false,
  appName = "Your App",
  statusBar = 0,
  screenRadius = 0,
  now,
}: {
  sheet: PurchaseSheet;
  onSettle: (outcome: PurchaseOutcome) => void;
  closing?: boolean;
  appName?: string;
  statusBar?: number;
  screenRadius?: number;
  now?: Date;
}) => {
  const pay = useStripePay(onSettle);
  const loaded = useLoaded(SAFARI_LOAD_MS);
  const leave = () => onSettle(pay.dismissed);
  return (
    <div
      className={`absolute inset-0 ${closing ? "sw-switch-away" : "sw-switch-arrive"}`}
      data-testid="hosted-checkout"
      data-step={pay.step}
      data-state={closing ? "closed" : "open"}
      aria-hidden={closing || undefined}
      style={{ "--sw-switch-radius": `${screenRadius}px` } as React.CSSProperties}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <SafariScreen host={STRIPE_CHECKOUT_HOST} loaded={loaded}>
        <div
          className="absolute inset-x-0 top-0 bottom-0 overflow-y-auto"
          style={{
            paddingTop: statusBar,
            paddingBottom: 120,
            background: "#ffffff",
            scrollbarWidth: "none",
            fontFamily: FONT,
            color: INK,
            WebkitFontSmoothing: "antialiased",
          }}
        >
          <div style={{ padding: "0 16px" }}>
            <div className="flex items-center" style={{ height: 52, gap: 10 }}>
              <button
                type="button"
                aria-label="Back"
                disabled={closing || pay.busy}
                onClick={leave}
                className="flex items-center"
                style={{ gap: 10, cursor: pay.busy ? "default" : "pointer" }}
              >
                <BackArrow />
                <span
                  aria-hidden="true"
                  className="flex items-center justify-center rounded-full"
                  style={{
                    width: 24,
                    height: 24,
                    background: "rgb(240, 240, 242)",
                    fontSize: 12,
                    fontWeight: 600,
                    color: "rgba(26, 26, 26, 0.7)",
                  }}
                >
                  {appName.slice(0, 1).toUpperCase()}
                </span>
                <span style={{ fontSize: 14, fontWeight: 500 }}>{appName}</span>
              </button>
            </div>
            <Summary sheet={sheet} now={now} />
            {sheet.wallet && (
              <>
                <button
                  type="button"
                  aria-label="Pay with Apple Pay"
                  data-testid="hosted-apple-pay"
                  disabled={closing || pay.busy}
                  onClick={() => onSettle("completed")}
                  className="flex w-full cursor-pointer items-center justify-center"
                  style={{ marginTop: 32, height: 48, borderRadius: 6, background: "#000000" }}
                >
                  <span style={{ color: "#ffffff" }}>
                    <ApplePayMark height={22} />
                  </span>
                </button>
                <div
                  className="flex items-center"
                  style={{ margin: "24px 0", gap: 12, fontSize: 14, color: "rgba(26,26,26,0.6)" }}
                >
                  <span className="flex-1" style={{ height: 1, background: "rgb(224,224,224)" }} />
                  Or pay with card
                  <span className="flex-1" style={{ height: 1, background: "rgb(224,224,224)" }} />
                </div>
              </>
            )}
            <div style={sheet.wallet ? undefined : { marginTop: 32 }}>
              <CardForm pay={pay} appName={appName} sheet={sheet} divided={false} />
            </div>
          </div>
        </div>
      </SafariScreen>
      <button
        type="button"
        aria-label={`Back to ${appName}`}
        data-testid="safari-breadcrumb"
        disabled={closing || pay.busy}
        onClick={leave}
        className="absolute cursor-pointer"
        style={{ left: 8, top: statusBar / 2, width: 130, height: 20, background: "transparent" }}
      />
    </div>
  );
};
