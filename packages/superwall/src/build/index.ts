import * as fs from "node:fs";
import * as path from "node:path";
import {
  backgroundOf,
  checkoutModeOf,
  configFor,
  normalizePlatform,
  resolveLocale,
  teleportOf,
  type SuperwallBillingPlan,
  type SuperwallConfig,
} from "@superwall/runtime";
import react from "@vitejs/plugin-react-swc";
import { build as viteBuild, type InlineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import {
  ASSET_INLINE_LIMIT,
  EXTRA_ASSET_TYPES,
  alwaysHosted,
  assetFileName,
  collectAssets,
  injectRouteAssets,
  sha256,
  type CollectedAssets,
  type SnapshotAsset,
} from "./assets";
import { assertBundlerBuilds, onRollupWarning } from "./bundler";
import { hostedFonts } from "./fonts";
import { entrySource, type EntrySourceOptions } from "./entry";
import { localeCatalogs, missingMessageWarnings } from "./messages";
import { localNotificationsOf } from "./notifications";
import { optimizeMedia, type MediaReport, type OptimizedAsset } from "./optimize";
import { prerenderTeleportPages, type TeleportPage } from "./prerender";
import {
  inlineProductsOf,
  pageProductIdsOf,
  resolveBillingPlans,
  resolveConfigProducts,
  resolveProductIds,
  type ProductCatalogue,
  type ProductStores,
} from "./products";
import { checkoutNeedsPaymentUi, paywallSettingsOf, type PaywallSettings } from "./settings";
import { loadSurfaceConfig } from "../config/load";
import { localesOf } from "../config/messages";
import type { PaywallDefinition } from "../config/paywall";
import type { DiscoveredSurface, Project } from "../discover";
import { renderDocument, withModuleScriptsLast, withTeleportPages } from "../document";

export * from "./assets";
export type { OptimizedAsset } from "./optimize";
export * from "./products";
export { entrySource, type EntrySourceOptions } from "./entry";
export * from "./prerender";

export type BuiltSnapshot = {
  surface: DiscoveredSurface;
  name: string;
  products: Record<string, string>;
  billingPlans: Record<string, SuperwallBillingPlan>;
  checkout: ReturnType<typeof checkoutModeOf>;
  background: ReturnType<typeof backgroundOf>;
  settings: PaywallSettings;
  locales: string[];
  snapshotId: string;
  html: string;
  bytes: number;
  htmlFile: string;
  definition: PaywallDefinition | undefined;
  config: SuperwallConfig;
  assets: SnapshotAsset[];
  assetBytes: number;
  optimized: OptimizedAsset[];
  externalSources: string[];
  teleportRoute: string | undefined;
  teleportPages: TeleportPage[];
  warnings: string[];
};

export type BuildOptions = {
  assetBaseUrl?: string;
  platform?: string;
  catalogue?: ProductCatalogue;
  stores?: ProductStores;
  optimizeAssets?: boolean;
};

export const titleCase = (id: string): string =>
  id
    .split(/[-_]/)
    .filter((word) => word.length > 0)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

export const buildSnapshot = async (
  project: Project,
  surface: DiscoveredSurface,
  options: BuildOptions = {},
): Promise<BuiltSnapshot> => {
  assertBundlerBuilds();
  const { assetBaseUrl } = options;
  const platform = normalizePlatform(options.platform);
  const variant = platform === undefined ? [] : [platform];
  const entryDir = path.join(
    project.superwallDir,
    ".superwall/entries",
    surface.kind,
    surface.id,
    ...variant,
  );
  const outDir = path.join(
    project.superwallDir,
    ".superwall/dist",
    surface.kind,
    surface.id,
    ...variant,
  );
  fs.mkdirSync(entryDir, { recursive: true });

  const { definition, config } = await loadSurfaceConfig(surface);
  const products = resolveProductIds(config, surface, platform);
  const pageProducts = pageProductIdsOf(products, options.stores);
  const billingPlans = resolveBillingPlans(config, surface, platform);
  const reminders = await localNotificationsOf(config, platform, {
    label: `${surface.kind}s/${surface.id}`,
    superwallDir: project.superwallDir,
    products,
    catalogue: options.catalogue,
    messages: () => localeCatalogs(project, surface, definition),
  });
  const settings: PaywallSettings = {
    ...paywallSettingsOf(config, platform),
    ...(reminders.notifications === undefined
      ? {}
      : { local_notifications: reminders.notifications }),
  };
  const locales = localesOf(project, surface, definition);
  const messageWarnings = await missingMessageWarnings(project, surface, definition);

  const entry: Omit<EntrySourceOptions, "target"> = {
    entryDir,
    project,
    surface,
    config,
    products: platform === undefined ? undefined : pageProducts,
    inlineProducts:
      platform === undefined
        ? undefined
        : inlineProductsOf(products, options.catalogue, options.stores),
  };
  fs.writeFileSync(path.join(entryDir, "entry.jsx"), entrySource(entry));
  fs.writeFileSync(
    path.join(entryDir, "index.html"),
    renderDocument({
      title: `${surface.id} — superwall`,
      config,
      entry: "./entry.jsx",
      platform,
    }),
  );

  let collected: CollectedAssets = { assets: [], routes: {}, externalSources: [] };

  const cacheDir = path.join(project.superwallDir, ".superwall/media");
  const fonts: MediaReport = { optimized: [], warnings: [] };
  const media =
    options.optimizeAssets === false
      ? undefined
      : optimizeMedia({
          root: project.superwallDir,
          cacheDir,
        });
  const plugins = [
    ...(media === undefined ? [] : [media]),
    react(),
    ...(platform === undefined ? [] : [resolveConfigProducts(surface.configFile, pageProducts)]),
  ];
  const teleportEnabled = definition === undefined || config.teleport !== undefined;
  const shared: InlineConfig = {
    define: {
      __SW_TELEPORT_ENABLED__: teleportEnabled,
      __SW_PAYMENT_UI_ENABLED__: teleportEnabled || checkoutNeedsPaymentUi(config.checkout),
    },
    configFile: false,
    envFile: false,
    root: entryDir,
    base: "./",
    logLevel: "warn",
    assetsInclude: EXTRA_ASSET_TYPES.map((extension) => `**/*.${extension}`),
    esbuild: { jsx: "automatic", jsxImportSource: "react" },
    plugins,
    resolve: {
      dedupe: ["react", "react-dom"],
      alias: { "@": project.superwallDir },
    },
    ...(assetBaseUrl === undefined
      ? {}
      : { experimental: { renderBuiltUrl: (filename) => `${assetBaseUrl}/${filename}` } }),
    build: {
      assetsInlineLimit:
        assetBaseUrl === undefined
          ? Number.MAX_SAFE_INTEGER
          : (filePath: string, content: Buffer) =>
              alwaysHosted(filePath) ? false : content.length <= ASSET_INLINE_LIMIT,
    },
  };

  await viteBuild({
    ...shared,
    plugins: [
      ...plugins,
      collectAssets(
        entryDir,
        project.superwallDir,
        surface,
        assetBaseUrl,
        locales,
        (value) => {
          collected = value;
        },
        media?.sourcesOf,
      ),
      ...(media && assetBaseUrl !== undefined
        ? [hostedFonts(assetBaseUrl, cacheDir, () => collected, fonts)]
        : []),
      viteSingleFile({ useRecommendedBuildConfig: false, removeViteModuleLoader: true }),
    ],
    build: {
      ...shared.build,
      outDir,
      emptyOutDir: true,
      assetsDir: "",
      cssCodeSplit: false,
      rollupOptions: {
        onwarn: onRollupWarning,
        output: {
          inlineDynamicImports: true,
          assetFileNames: assetFileName,
        },
      },
    },
  });

  if (collected.misplaced !== undefined) throw new Error(collected.misplaced);
  const optimized = media?.report() ?? { optimized: [], warnings: [] };

  optimized.optimized.push(...fonts.optimized);
  optimized.warnings.push(...fonts.warnings);
  const route = teleportOf(config.teleport)?.route;
  const prerendered =
    platform === undefined || route === undefined
      ? { locales: [], pages: [], warnings: [] }
      : await prerenderTeleportPages({
          entry,
          vite: shared,
          route,
          defaultLocale: resolveLocale(undefined, config.localization),
          locales,
          products,
        });

  const html = withTeleportPages(
    withModuleScriptsLast(
      injectRouteAssets(fs.readFileSync(path.join(outDir, "index.html"), "utf8"), collected.routes),
    ),
    prerendered.locales,
  );
  const htmlFile = path.join(outDir, "snapshot.html");
  fs.writeFileSync(htmlFile, html);

  return {
    surface,
    name: definition?.name?.trim() || titleCase(surface.id),
    products,
    billingPlans,
    checkout: checkoutModeOf(config.checkout),
    background: backgroundOf(configFor(config, platform)?.background),
    settings,
    snapshotId: sha256(html),
    html,
    bytes: Buffer.byteLength(html),
    htmlFile,
    definition,
    config,
    locales,
    assets: collected.assets,
    assetBytes: collected.assets.reduce((total, asset) => total + asset.bytes, 0),
    optimized: optimized.optimized,
    externalSources: collected.externalSources,
    teleportRoute: route,
    teleportPages: prerendered.pages,
    warnings: [
      ...messageWarnings,
      ...reminders.warnings,
      ...optimized.warnings,
      ...prerendered.warnings,
    ],
  };
};
