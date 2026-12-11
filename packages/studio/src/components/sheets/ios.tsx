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
  close: string;
  closeEdge: string;
  closeBorder: string;
  closeHighlight: string;
  closeShadow: string;
  blueRim: string;
  blueEdge: string;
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
    blue: "#0185fa",
    close: "#f8f7fc",
    closeEdge: "#f3f3f7",
    closeBorder: "rgba(60, 60, 67, 0.36)",
    closeHighlight: "rgba(255, 255, 255, 0.95)",
    closeShadow: "0 5px 14px rgba(0, 0, 0, 0.045)",
    blueRim: "rgba(24, 186, 255, 0.95)",
    blueEdge: "rgba(0, 96, 204, 0.85)",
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
    blue: "#0492fe",
    close: "#3a3a3d",
    closeEdge: "#3b3b3d",
    closeBorder: "rgba(0, 0, 0, 0.9)",
    closeHighlight: "rgba(255, 255, 255, 0.24)",
    closeShadow: "inset 0 -1.5px 1.5px rgba(255, 255, 255, 0.05)",
    blueRim: "rgba(16, 200, 255, 0.95)",
    blueEdge: "rgba(0, 0, 0, 0.9)",
    alert: "rgba(44, 44, 46, 0.96)",
    alertRim: "rgba(255, 255, 255, 0.12)",
  },
};

export const IOS_FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro", "Helvetica Neue", system-ui, sans-serif';

const IOS_TRACKING: Record<number, number> = {
  11: 0.06,
  12: 0,
  13: -0.08,
  14: -0.15,
  15: -0.23,
  16: -0.31,
  17: -0.43,
  20: -0.45,
  22: -0.26,
};

export const iosType = (size: number): { fontSize: number; letterSpacing: number } => ({
  fontSize: size,
  letterSpacing: IOS_TRACKING[size] ?? 0,
});

export const IOS_SHEET_INSET = 8;

export const IOS_SHEET_TOP_RADIUS = 36;

export const iosSheetBottomRadius = (screenRadius: number | undefined): number =>
  screenRadius !== undefined && screenRadius > IOS_SHEET_INSET
    ? screenRadius - IOS_SHEET_INSET
    : IOS_SHEET_TOP_RADIUS;

export const useMeasuredHeight = (): [
  (node: HTMLDivElement | null) => void,
  number | undefined,
] => {
  const [node, setNode] = React.useState<HTMLDivElement | null>(null);
  const [height, setHeight] = React.useState<number | undefined>(undefined);
  React.useLayoutEffect(() => {
    if (node === null || typeof ResizeObserver === "undefined") return;
    const measure = () => setHeight(node.offsetHeight);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [node]);
  return [setNode, height];
};

export const IosPanel = ({
  label,
  palette,
  screenRadius,
  footer,
  fitted = false,
  children,
}: React.PropsWithChildren<{
  label: string;
  palette: IosPalette;
  screenRadius?: number | undefined;
  footer?: React.ReactNode;
  fitted?: boolean;
}>) => {
  const [content, measured] = useMeasuredHeight();
  const height = fitted ? undefined : measured;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className={`sw-pay-sheet ${fitted ? "" : "sw-pay-resize "}absolute flex flex-col overflow-hidden`}
      style={{
        left: IOS_SHEET_INSET,
        right: IOS_SHEET_INSET,
        bottom: IOS_SHEET_INSET,
        height,
        maxHeight: `calc(100% - ${IOS_SHEET_INSET + 48}px)`,
        borderRadius: `${IOS_SHEET_TOP_RADIUS}px ${IOS_SHEET_TOP_RADIUS}px ${iosSheetBottomRadius(screenRadius)}px ${iosSheetBottomRadius(screenRadius)}px`,
        background: palette.sheet,
        color: palette.label,
        fontFamily: IOS_FONT,
        boxShadow: "0 0 24px rgba(0, 0, 0, 0.12)",
      }}
    >
      <div ref={content} className="relative flex min-h-0 flex-col overflow-y-auto">
        {children}
      </div>
      {footer !== undefined && <div className="absolute inset-x-0 bottom-0">{footer}</div>}
    </div>
  );
};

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
    className="sw-pay-press absolute flex items-center justify-center rounded-full"
    style={{
      left: 15,
      top: 15,
      width: 44,
      height: 44,
      background: `radial-gradient(circle at 50% 62%, ${palette.close} 0%, ${palette.close} 42%, ${palette.closeEdge} 88%)`,
      boxShadow: [
        `0 0 0 0.35px ${palette.closeBorder}`,
        `inset 0 0.75px 0.5px ${palette.closeHighlight}`,
        palette.closeShadow,
      ].join(", "),
      color: disabled && dimWhenDisabled ? palette.secondary : palette.label,
      cursor: disabled ? "default" : "pointer",
      transition: "color 200ms ease-out",
    }}
  >
    <SheetCloseGlyph />
  </button>
);

export const IosButton = ({
  palette,
  width,
  minWidth,
  height,
  weight = 500,
  marginTop,
  onClick,
  children,
}: React.PropsWithChildren<{
  palette: IosPalette;
  width?: number;
  minWidth?: number;
  height: number;
  weight?: number;
  marginTop?: number;
  onClick: () => void;
}>) => (
  <button
    type="button"
    onClick={onClick}
    className="sw-pay-press rounded-full text-white"
    style={{
      width,
      minWidth,
      height,
      marginTop,
      padding: width === undefined ? "0 24px" : 0,
      background: palette.blue,
      boxShadow: [
        `0 0 0 0.35px ${palette.blueEdge}`,
        `inset 0 1px 1.5px ${palette.blueRim}`,
        `inset 0 -1.25px 1.5px ${palette.blueRim}`,
      ].join(", "),
      ...iosType(17),
      fontWeight: weight,
      cursor: "pointer",
    }}
  >
    {children}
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
    <circle
      cx="13"
      cy="13"
      r="11.5"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeDasharray="54 18.3"
      fill="none"
    />
  </svg>
);
