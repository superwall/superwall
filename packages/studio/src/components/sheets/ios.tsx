import * as React from "react";
import { SheetCloseGlyph } from "../icons";

export type IosPalette = {
  sheet: string;
  row: string;
  pill: string;
  strip: string;
  label: string;
  secondary: string;
  separator: string;
  blue: string;
  red: string;
  close: string;
  closeBorder: string;
  alert: string;
  alertRim: string;
};

export const IOS_PALETTE: Record<"light" | "dark", IosPalette> = {
  light: {
    sheet: "#f2f2f7",
    row: "#ffffff",
    pill: "#e3e3e8",
    strip: "#f9f9fb",
    label: "#000000",
    secondary: "rgba(60, 60, 67, 0.6)",
    separator: "rgba(60, 60, 67, 0.18)",
    blue: "#0088ff",
    red: "#ff383c",
    close: "#ffffff",
    closeBorder: "rgba(0, 0, 0, 0.08)",
    alert: "rgba(237, 237, 237, 0.95)",
    alertRim: "rgba(0, 0, 0, 0.14)",
  },
  dark: {
    sheet: "#1c1c1e",
    row: "#2c2c2e",
    pill: "#3a3a3c",
    strip: "#232426",
    label: "#ffffff",
    secondary: "rgba(235, 235, 245, 0.6)",
    separator: "rgba(84, 84, 88, 0.6)",
    blue: "#0091ff",
    red: "#ff4245",
    close: "#3a3a3c",
    closeBorder: "rgba(255, 255, 255, 0.06)",
    alert: "rgba(44, 44, 46, 0.96)",
    alertRim: "rgba(255, 255, 255, 0.12)",
  },
};

export const IOS_FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro", "Helvetica Neue", system-ui, sans-serif';

export const IOS_SHEET_INSET = 8;

export const IOS_SHEET_TOP_RADIUS = 36;

export const iosSheetBottomRadius = (screenRadius: number | undefined): number =>
  screenRadius !== undefined && screenRadius > IOS_SHEET_INSET
    ? screenRadius - IOS_SHEET_INSET
    : IOS_SHEET_TOP_RADIUS;

export const IosPanel = ({
  label,
  palette,
  screenRadius,
  children,
}: React.PropsWithChildren<{
  label: string;
  palette: IosPalette;
  screenRadius?: number | undefined;
}>) => (
  <div
    role="dialog"
    aria-modal="true"
    aria-label={label}
    className="sw-pay-sheet absolute flex flex-col overflow-hidden"
    style={{
      left: IOS_SHEET_INSET,
      right: IOS_SHEET_INSET,
      bottom: IOS_SHEET_INSET,
      borderRadius: `${IOS_SHEET_TOP_RADIUS}px ${IOS_SHEET_TOP_RADIUS}px ${iosSheetBottomRadius(screenRadius)}px ${iosSheetBottomRadius(screenRadius)}px`,
      background: palette.sheet,
      color: palette.label,
      fontFamily: IOS_FONT,
      boxShadow: "0 0 24px rgba(0, 0, 0, 0.12)",
    }}
  >
    {children}
  </div>
);

export const IosCloseButton = ({
  palette,
  disabled = false,
  dimWhenDisabled = true,
  onClick,
}: {
  palette: IosPalette;
  disabled?: boolean;
  dimWhenDisabled?: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    aria-label="Close"
    disabled={disabled}
    onClick={onClick}
    className="absolute flex items-center justify-center rounded-full"
    style={{
      left: 15,
      top: 15,
      width: 44,
      height: 44,
      background: palette.close,
      border: `0.5px solid ${palette.closeBorder}`,
      boxShadow: "0 1px 3px rgba(0, 0, 0, 0.06)",
      color: disabled && dimWhenDisabled ? palette.secondary : palette.label,
      cursor: disabled ? "default" : "pointer",
    }}
  >
    <SheetCloseGlyph />
  </button>
);

export const IosSpokes = ({ size = 18 }: { size?: number }) => (
  <svg viewBox="0 0 37 37" width={size} height={size} aria-hidden="true" className="sw-pay-spokes">
    {[0, 1, 2, 3, 4, 5, 6, 7].map((spoke) => (
      <rect
        key={spoke}
        x="16.5"
        y="2"
        width="4"
        height="10"
        rx="2"
        fill="currentColor"
        transform={`rotate(${spoke * 45} 18.5 18.5)`}
        style={{ animationDelay: `${(spoke * 0.1 - 0.8).toFixed(1)}s` }}
      />
    ))}
  </svg>
);

export const IosRing = ({ color, size = 26 }: { color: string; size?: number }) => (
  <svg
    viewBox="0 0 26 26"
    width={size}
    height={size}
    aria-hidden="true"
    className="sw-pay-ring"
    style={{ color }}
  >
    <circle cx="13" cy="13" r="11.5" stroke="currentColor" strokeWidth="1.2" fill="none" />
  </svg>
);
