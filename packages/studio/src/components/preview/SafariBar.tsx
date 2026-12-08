import * as React from "react";

export const SAFARI_HOST = "superwall.com";

export const SAFARI_LOAD_MS = 800;

const BAR = { inset: 34, button: 48, gap: 8, bottom: 34 } as const;

const LIGHT_GLASS: React.CSSProperties = {
  background: "rgba(246, 246, 246, 0.62)",
  backdropFilter: "blur(24px) saturate(180%)",
  WebkitBackdropFilter: "blur(24px) saturate(180%)",
  boxShadow:
    "inset 0 1px 0.5px rgba(255, 255, 255, 0.95), inset 0 -1px 0.5px rgba(255, 255, 255, 0.85), 0 0 0 0.5px rgba(0, 0, 0, 0.07), 0 2px 8px rgba(0, 0, 0, 0.05)",
};

const DARK_GLASS: React.CSSProperties = {
  background: "rgba(44, 44, 46, 0.62)",
  backdropFilter: "blur(24px) saturate(180%)",
  WebkitBackdropFilter: "blur(24px) saturate(180%)",
  boxShadow:
    "inset 0 1px 0.5px rgba(255, 255, 255, 0.22), inset 0 -1px 0.5px rgba(255, 255, 255, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.4), 0 2px 8px rgba(0, 0, 0, 0.2)",
};

const Svg = ({ size, children }: React.PropsWithChildren<{ size: number }>) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className="shrink-0"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const PageMenu = () => (
  <Svg size={20}>
    <path d="M3.5 6.5h17" />
    <path d="M3.5 12h17" />
    <path d="M3.5 17.5h11" />
  </Svg>
);

const Reload = () => (
  <Svg size={21}>
    <path d="M19.5 12.5a7.5 7.5 0 1 1-2.6-6.2" />
    <path d="M17.5 2.5v4.2h-4.2" />
  </Svg>
);

const Stop = () => (
  <Svg size={20}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
);

const Back = () => (
  <Svg size={26}>
    <path d="m14.5 5.5-6.5 6.5 6.5 6.5" />
  </Svg>
);

const TabsGlyph = () => (
  <Svg size={24}>
    <rect x="7.5" y="7.5" width="13" height="13" rx="3" />
    <path d="M16.5 4.5c-.4-1-1.3-1.5-2.5-1.5H6c-1.7 0-3 1.3-3 3v8c0 1.2.6 2.1 1.5 2.5" />
  </Svg>
);

const Circle = ({ glass, children }: React.PropsWithChildren<{ glass: React.CSSProperties }>) => (
  <div
    className="flex shrink-0 items-center justify-center rounded-full"
    style={{ width: BAR.button, height: BAR.button, ...glass }}
  >
    {children}
  </div>
);

/** Safari's compact bottom bar on an iPhone, measured from the iOS 27.2 simulator. */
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
  const glass = dark ? DARK_GLASS : LIGHT_GLASS;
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
      <Circle glass={glass}>
        <span style={{ color: dark ? "rgba(255,255,255,0.3)" : "rgba(0,0,0,0.22)" }}>
          <Back />
        </span>
      </Circle>
      <div
        className="relative flex min-w-0 flex-1 items-center overflow-hidden"
        style={{
          height: BAR.button,
          borderRadius: BAR.button / 2,
          paddingLeft: 18,
          paddingRight: 16,
          ...glass,
        }}
      >
        <PageMenu />
        <span
          className="min-w-0 flex-1 truncate text-center"
          style={{ fontSize: 17, letterSpacing: -0.43, fontWeight: 400 }}
        >
          {host}
        </span>
        {loading ? <Stop /> : <Reload />}
        {loading && (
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
        )}
      </div>
      <Circle glass={glass}>
        <TabsGlyph />
      </Circle>
    </div>
  );
};

/** A page in Safari on an iPhone: the page under the bar, blank until it has loaded. */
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
