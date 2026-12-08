import * as React from "react";

export const SAFARI_HOST = "superwall.com";

export const SAFARI_LOAD_MS = 800;

const BAR = { inset: 34, button: 48, gap: 7, bottom: 34 } as const;

type GlassTone = {
  base: string;
  rim: string;
  shadow: string;
};

const GLASS: Record<"light" | "dark", GlassTone> = {
  light: {
    base: "rgba(255, 255, 255, 0.02)",
    rim: "linear-gradient(to bottom, rgba(0, 0, 0, 0.06), rgba(0, 0, 0, 0.19) 32%, rgba(0, 0, 0, 0.19) 68%, rgba(0, 0, 0, 0.08))",
    shadow:
      "inset 0 1px 0 rgba(255, 255, 255, 1), inset 0 -1px 0 rgba(255, 255, 255, 0.95), inset 0 0 16px 2px rgba(0, 0, 0, 0.032), 0 4px 9px -3px rgba(0, 0, 0, 0.035)",
  },
  dark: {
    base: "rgba(255, 255, 255, 0.07)",
    rim: "linear-gradient(to bottom, rgba(255, 255, 255, 0.24), rgba(255, 255, 255, 0.1) 32%, rgba(255, 255, 255, 0.1) 68%, rgba(255, 255, 255, 0.16))",
    shadow:
      "inset 0 0.67px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(255, 255, 255, 0.14), inset 0 0 18px 1px rgba(255, 255, 255, 0.03), 0 5px 14px -3px rgba(0, 0, 0, 0.4)",
  },
};

const RIM_MASK = "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)";

const Glass = ({
  tone,
  className,
  style,
  children,
}: React.PropsWithChildren<{
  tone: GlassTone;
  className?: string;
  style?: React.CSSProperties;
}>) => (
  <div
    className={`relative ${className ?? ""}`}
    data-glass=""
    style={{
      borderRadius: BAR.button / 2,
      height: BAR.button,
      background: tone.base,
      backdropFilter: "blur(2px)",
      WebkitBackdropFilter: "blur(2px)",
      boxShadow: tone.shadow,
      ...style,
    }}
  >
    <span
      aria-hidden="true"
      className="pointer-events-none absolute"
      style={{
        inset: -0.67,
        borderRadius: BAR.button / 2 + 0.67,
        padding: 0.67,
        background: tone.rim,
        WebkitMask: RIM_MASK,
        WebkitMaskComposite: "xor",
        mask: RIM_MASK,
        maskComposite: "exclude",
      }}
    />
    {children}
  </div>
);

const Glyph = ({
  width,
  height,
  viewBox,
  weight = 1.7,
  children,
}: React.PropsWithChildren<{
  width: number;
  height: number;
  viewBox: string;
  weight?: number;
}>) => (
  <svg
    width={width}
    height={height}
    viewBox={viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={weight}
    strokeLinecap="round"
    strokeLinejoin="round"
    className="shrink-0"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const PageMenu = () => (
  <Glyph width={16.4} height={12.2} viewBox="0 0 16.4 12.2">
    <path d="M0.85 0.85H15.55" />
    <path d="M0.85 6.05H15.55" />
    <path d="M0.85 11.25H9.45" />
  </Glyph>
);

const Reload = () => (
  <Glyph width={18} height={20} viewBox="-9 -11 18 20">
    <path d="M7.2 1.2A7.3 7.3 0 1 1 0 -7.3" />
    <path d="M-2.6 -10.2L1 -7.1L-2.2 -3.6" />
  </Glyph>
);

const Stop = () => (
  <Glyph width={16} height={16} viewBox="-8 -8 16 16">
    <path d="M-5.5 -5.5L5.5 5.5M5.5 -5.5L-5.5 5.5" />
  </Glyph>
);

const Back = () => (
  <Glyph width={20} height={20} viewBox="-10 -10 20 20" weight={2.1}>
    <path d="M3.3 -8.5L-5.8 0L3.3 8.5" />
  </Glyph>
);

const TabsGlyph = () => (
  <Glyph width={26} height={26} viewBox="-12 -12 26 26">
    <path d="M6.2 -5.4V-7.6A2.9 2.9 0 0 0 3.3 -10.5H-7.6A2.9 2.9 0 0 0 -10.5 -7.6V3.1A2.9 2.9 0 0 0 -7.6 6H-5.2" />
    <rect x="-5.2" y="-5.5" width="16.7" height="16" rx="2.9" />
  </Glyph>
);

const Circle = ({ tone, children }: React.PropsWithChildren<{ tone: GlassTone }>) => (
  <Glass
    tone={tone}
    className="flex shrink-0 items-center justify-center"
    style={{ width: BAR.button }}
  >
    {children}
  </Glass>
);

export const SafariBottomBar = ({
  host = SAFARI_HOST,
  loading = false,
  theme = "light",
}: {
  host?: string;
  loading?: boolean;
  theme?: "light" | "dark";
}) => {
  const dark = theme === "dark";
  const tone = GLASS[theme];
  const ink = dark ? "#ffffff" : "#000000";
  return (
    <div
      className="absolute inset-x-0 flex items-center"
      data-testid="browser-bottom-bar"
      data-loading={loading || undefined}
      style={{
        bottom: BAR.bottom,
        height: BAR.button,
        paddingLeft: BAR.inset,
        paddingRight: BAR.inset,
        gap: BAR.gap,
        color: ink,
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif',
      }}
    >
      <Circle tone={tone}>
        <span className="flex" style={{ color: dark ? "#5b5b5e" : "#cdcdcc" }}>
          <Back />
        </span>
      </Circle>
      <Glass
        tone={tone}
        className="flex min-w-0 flex-1 items-center"
        style={{ paddingLeft: 17.4, paddingRight: 13.4 }}
      >
        <PageMenu />
        <span
          className="min-w-0 flex-1 truncate text-center"
          style={{ fontSize: 17, letterSpacing: -0.43, fontWeight: 500 }}
        >
          {host}
        </span>
        <span className="flex w-[18px] justify-center">{loading ? <Stop /> : <Reload />}</span>
        {loading && (
          <span
            className="pointer-events-none absolute inset-0 overflow-hidden"
            style={{ borderRadius: "inherit" }}
          >
            <span
              className="sw-safari-progress absolute bottom-0 left-0"
              data-testid="safari-progress"
              style={
                {
                  height: 2.5,
                  background: "#0a84ff",
                  "--sw-safari-load": `${SAFARI_LOAD_MS}ms`,
                } as React.CSSProperties
              }
            />
          </span>
        )}
      </Glass>
      <Circle tone={tone}>
        <TabsGlyph />
      </Circle>
    </div>
  );
};

export const SafariScreen = ({
  host = SAFARI_HOST,
  theme = "light",
  loaded,
  page = "#ffffff",
  children,
}: React.PropsWithChildren<{
  host?: string;
  theme?: "light" | "dark";
  loaded: boolean;
  page?: string;
}>) => (
  <div className="absolute inset-0 overflow-hidden">
    {children}
    <div
      className="sw-safari-blank pointer-events-none absolute inset-0"
      data-testid="safari-blank"
      style={{ background: page, opacity: loaded ? 0 : 1 }}
    />
    <SafariBottomBar host={host} loading={!loaded} theme={theme} />
  </div>
);

export const useLoaded = (delayMs: number): boolean => {
  const [loaded, setLoaded] = React.useState(false);
  React.useEffect(() => {
    const timer = setTimeout(() => setLoaded(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);
  return loaded;
};
