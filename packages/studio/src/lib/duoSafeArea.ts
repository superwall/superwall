import { safeAreaFor, type SafeAreaInsets, type StudioDevice } from "./devices";
import type { StudioOriginSafeArea } from "./surfaces";

export type DuoSafeAreaBox = {
  mode: "fill" | "black";
  insets: SafeAreaInsets;
  strip: string;
};

export type DuoSafeAreaHost =
  | { status: "inset"; box: DuoSafeAreaBox }
  | { status: "unreadable"; notice: { text: string; detail: string } }
  | undefined;

const BLACK = "#000";

export const duoSafeAreaHost = (
  safeArea: StudioOriginSafeArea | undefined,
  device: StudioDevice,
  landscape: boolean,
  web: boolean,
  theme: "light" | "dark",
): DuoSafeAreaHost => {
  if (web || device.chrome?.duo === undefined || device.device?.platform !== "iOS") {
    return undefined;
  }
  const insets = safeAreaFor(device, landscape);
  if (insets === undefined || safeArea === undefined) return undefined;
  if (safeArea.status === "unreadable") {
    return {
      status: "unreadable",
      notice: {
        text: "Couldn’t read the iPhone Duo safe area",
        detail: `This pane may not match the editor on the iPhone Duo: ${safeArea.reason}`,
      },
    };
  }
  if (safeArea.mode !== "fill" && safeArea.mode !== "black") return undefined;
  const strip =
    safeArea.mode === "black"
      ? BLACK
      : theme === "dark"
        ? (safeArea.background?.dark ?? safeArea.background?.light ?? BLACK)
        : (safeArea.background?.light ?? "#fff");
  return { status: "inset", box: { mode: safeArea.mode, insets, strip } };
};

export type InsetRect = {
  top: number;
  left: number;
  width: number;
  height: number;
  radius: string;
};

export const insetRect = (
  box: DuoSafeAreaBox,
  size: { width: number; height: number },
): InsetRect => {
  const { top, right, left } = box.insets;
  const corners = [top + left, top + right, right, left];
  return {
    top,
    left,
    width: size.width - left - right,
    height: size.height - top,
    radius:
      box.mode === "black" ? corners.map((edges) => (edges > 0 ? "20px" : "0")).join(" ") : "0",
  };
};
