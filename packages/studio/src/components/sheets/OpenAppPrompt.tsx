import { IOS_FONT, iosType } from "./ios";

const PROMPT = {
  light: { surface: "#f4f4f8", title: "#000000", action: "#009dff" },
  dark: { surface: "#252528", title: "#ffffff", action: "#55a6ff" },
} as const;

const DIM = "rgba(0, 0, 0, 0.336)";

export const openAppTitle = (appName: string | undefined): string =>
  `Open this page in “${appName ?? "Your App"}”?`;

export const OpenAppPrompt = ({
  appName,
  theme = "light",
  top,
  bottom,
  onCancel,
  onOpen,
}: {
  appName?: string;
  theme?: "light" | "dark";
  top: number;
  bottom: number;
  onCancel: () => void;
  onOpen: () => void;
}) => {
  const colors = PROMPT[theme];
  const action = {
    ...iosType(17),
    lineHeight: "22px",
    color: colors.action,
    cursor: "pointer",
  } as const;
  return (
    <div
      className="absolute inset-0"
      data-testid="open-app-prompt"
      style={{ fontFamily: IOS_FONT }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="sw-open-dim absolute inset-x-0" style={{ top, bottom, background: DIM }} />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div
          role="alertdialog"
          aria-label={openAppTitle(appName)}
          className="sw-pay-alert pointer-events-auto flex flex-col"
          style={{
            width: "calc(100% - 40.6px)",
            minHeight: 96,
            marginTop: -36,
            padding: "15px 20.3px 15px",
            borderRadius: 16,
            background: colors.surface,
            boxShadow: "0 8px 40px rgba(0, 0, 0, 0.2)",
          }}
        >
          <span style={{ ...iosType(17), lineHeight: "22px", color: colors.title }}>
            {openAppTitle(appName)}
          </span>
          <div className="flex justify-end" style={{ marginTop: 22, gap: 22.3, paddingRight: 0.4 }}>
            <button type="button" style={action} onClick={onCancel}>
              Cancel
            </button>
            <button type="button" style={{ ...action, fontWeight: 600 }} onClick={onOpen}>
              Open
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
