import type {
  Samples,
  StudioActionName,
  StudioActionProgress,
  StudioActionRequest,
  StudioActionResult,
  StudioScreenshot,
  StudioStatus,
  StudioUpdate,
} from "./contract";
import type { StudioPresentation } from "./presentation";
import type { SampleDefaults } from "./variables";

export type { StudioPresentation } from "./presentation";

export type {
  AppScheme,
  ProductListing,
  ProductStore,
  Samples,
  StudioActionName,
  StudioActionProgress,
  StudioActionRequest,
  StudioActionResult,
  StudioScreenshot,
  StudioStatus,
  StudioVersion,
} from "./contract";

export type StudioSurfaceKind = "paywall" | "funnel";

export type StudioCheckout = "external" | "sheet" | "applePay";

export type StudioSurface = {
  kind: StudioSurfaceKind;
  id: string;
  project?: string;
  label?: string;
  version?: number;
  products?: Record<string, string>;
  routes: string[];
  locales: string[];
  platforms?: string[];
  presentation?: StudioPresentation;
  checkout?: StudioCheckout;
  paywallId?: string;
  paywallIdentifier?: string;
  origin?: StudioOrigin;
};

export type StudioScreenFramework =
  | "swiftui"
  | "uikit"
  | "compose"
  | "android-views"
  | "react-native"
  | "flutter";

export type StudioDuoSafeAreaMode = "ignore" | "fill" | "black" | "manual";

export type StudioOriginSafeArea =
  | {
      status: "read";
      mode?: StudioDuoSafeAreaMode;
      background?: { light: string; dark?: string };
    }
  | { status: "unreadable"; reason: string };

export type StudioOrigin =
  | { paywallId: string; url: string; safeArea?: StudioOriginSafeArea }
  | { path: string; framework: StudioScreenFramework; screenshot?: string };

export const SCREEN_FRAMEWORK_LABEL: Record<StudioScreenFramework, string> = {
  swiftui: "SwiftUI",
  uikit: "UIKit",
  compose: "Jetpack Compose",
  "android-views": "Android Views",
  "react-native": "React Native",
  flutter: "Flutter",
};

export const isScreenOrigin = (
  origin: StudioOrigin,
): origin is Extract<StudioOrigin, { path: string }> => "path" in origin;

export const hasOriginal = (surface: StudioSurface): boolean =>
  surface.origin !== undefined &&
  (!isScreenOrigin(surface.origin) || surface.origin.screenshot !== undefined);

export type PreviewUrlBuilder = (surface: StudioSurface) => string;

export type CompareTarget =
  | { type: "version"; version: number }
  | { type: "surface"; surface: StudioSurface }
  | { type: "origin" };

export type StudioActions = {
  offered: readonly StudioActionName[];
  run(
    surface: StudioSurface,
    request: StudioActionRequest,
    onStep?: StudioActionProgress,
  ): Promise<StudioActionResult>;
  status(surface: StudioSurface): Promise<StudioStatus>;
  samples?(surface: StudioSurface, platform: string | undefined): Promise<Samples>;
  pick?(version: number): void;
};

export type StudioAppIdentity = {
  name: string;
  iconUrl?: string;
};

export type StudioSource = {
  scheme?: string;
  networkOrigin?: string;
  title: string;
  app?: StudioAppIdentity;
  surfaces: StudioSurface[];
  diagnostics?: string[];
  samples?: SampleDefaults;
  previewUrl: PreviewUrlBuilder;
  standaloneUrl?: PreviewUrlBuilder;
  actions?: StudioActions;
  previewLink?: (surface: StudioSurface) => Promise<string>;
  screenshots?: (surface: StudioSurface) => Promise<StudioScreenshot[] | undefined>;
  compareHint?: string;
  update?: StudioUpdate;
};

export const hasActions = (source: StudioSource): boolean => source.actions !== undefined;
