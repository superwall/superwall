import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react-swc";
import { createServer, searchForWorkspaceRoot, type Plugin, type ViteDevServer } from "vite";
import type {
  AppScheme,
  StudioActionName,
  StudioActionProgress,
  StudioActionResult,
  StudioStatus,
  StudioUpdate,
} from "@superwall/studio/contract";
import { loadSurfaceConfig } from "../config/load";
import type { DiscoveredSurface } from "../discover";
import { injectPlatformLayer, PLATFORM_STYLESHEET_URL, renderDocument } from "../document";
import { EXTRA_ASSET_TYPES } from "../build/assets";
import { isScreenOrigin, originOf, readLock } from "../lock";
import {
  attachIdentifiers,
  attachSurfaceDetails,
  buildDeviceManifest,
  surfaceDetailsFrom,
} from "./device";
import { buildStudioProjects } from "./project";
import { createOriginSafeAreaReader } from "./origin";
import {
  findSurface,
  listScreenshots,
  loadSamples,
  postcssSearchDir,
  projectDependencies,
  projectModule,
  readActionRequest,
  readProjects,
  readSamplesPlatform,
  readScreenshotPage,
  resolvableFrom,
  type PreviewProject,
  type SamplesSource,
  type ScreenshotSource,
} from "./projects";
import { aliasColonPaths, colonAliasPlugin } from "./alias";
import { injectWebviewSimulation } from "./webview";

export { buildStudioProject } from "./project";
export type { PreviewProject } from "./projects";

const VIRTUAL_PROJECT_ID = "virtual:superwall/project";
const RESOLVED_VIRTUAL_PROJECT_ID = "\0" + VIRTUAL_PROJECT_ID;

const previewMount = fileURLToPath(new URL("./mount.tsx", import.meta.url));
const frameworkDir = fileURLToPath(new URL("../../", import.meta.url));
const viteClientDir = path.join(
  path.dirname(fs.realpathSync(createRequire(import.meta.url).resolve("vite/package.json"))),
  "dist",
  "client",
);
const viteClientFiles = ["client.mjs", "env.mjs"].map((file) => path.join(viteClientDir, file));

const studioDistDir = (): string | undefined => {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require.resolve("@superwall/studio/package.json");
    const dist = path.join(path.dirname(pkg), "dist");
    return fs.existsSync(path.join(dist, "index.html")) ? dist : undefined;
  } catch {
    return undefined;
  }
};

const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

const previewDocument = async (
  surface: DiscoveredSurface,
  platformStylesheet: string,
  mount: string,
): Promise<string> => {
  const { config } = await loadSurfaceConfig(surface);
  const document = renderDocument({
    title: `${surface.id} — superwall`,
    config,
    entry: `/@fs/${mount}`,
  });
  return injectWebviewSimulation(injectPlatformLayer(document, platformStylesheet));
};

const PREVIEW_ROUTE = /^\/preview\/(?:([a-z0-9-]+)\/)?(paywall|funnel)\/([a-z0-9-]+)\/?$/;
const ORIGINAL_ROUTE = /^\/__studio\/original\/(?:([a-z0-9-]+)\/)?(paywall|funnel)\/([a-z0-9-]+)$/;
const STUDIO_ROUTE = /^\/(?:[a-z0-9-]+\/)?(paywall|funnel)\/[a-z0-9-]+\/?$/;
const STATUS_ROUTE = /^\/__studio\/status\/(?:([a-z0-9-]+)\/)?(paywall|funnel)\/([a-z0-9-]+)$/;
const SCREENSHOT_ROUTE =
  /^\/__studio\/screenshot\/(?:([a-z0-9-]+)\/)?(paywall|funnel)\/([a-z0-9-]+)$/;
const SAMPLES_ROUTE = /^\/__studio\/samples\/(?:([a-z0-9-]+)\/)?(paywall|funnel)\/([a-z0-9-]+)$/;
const STUDIO_ASSET_PREFIX = "/__studio/";

const STUDIO_MISSING = `superwall studio is not built.

Run: bun run --filter '@superwall/studio' build
(or reinstall — the workspace postinstall builds it)`;

export type StudioActions = ScreenshotSource &
  SamplesSource & {
    appScheme?(): Promise<AppScheme>;
    run(
      action: StudioActionName,
      surface: DiscoveredSurface,
      onProgress?: StudioActionProgress,
      options?: { version?: number },
    ): Promise<StudioActionResult>;
    status(surface: DiscoveredSurface): Promise<StudioStatus>;
    update?(): StudioUpdate | undefined;
  };

const ACTION_NAMES: readonly StudioActionName[] = ["push", "promote", "publish"];

const readBody = (req: NodeJS.ReadableStream): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });

type Reply = { setHeader(name: string, value: string): void; end(body: string): void };

const json = (res: Reply, value: unknown) => {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(value));
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

let identifierCache: Record<string, string> = {};
let identifierRefreshAt = 0;
let identifierRefresh: Promise<void> | undefined;

const refreshIdentifiers = (
  entries: readonly PreviewProject[],
  studio: StudioActions | undefined,
): void => {
  if (!studio) return;
  if (identifierRefresh !== undefined) return;
  if (Date.now() - identifierRefreshAt < 60_000) return;
  identifierRefreshAt = Date.now();
  identifierRefresh = (async () => {
    const byPaywallId: Record<string, string> = {};
    for (const entry of entries) {
      for (const surface of entry.project.surfaces) {
        const status = await studio.status(surface).catch(() => undefined);
        if (status?.identifier !== undefined && status.paywallId !== undefined) {
          byPaywallId[status.paywallId] = status.identifier;
        }
      }
    }
    identifierCache = byPaywallId;
  })().finally(() => {
    identifierRefresh = undefined;
  });
};

export const PROJECT_CHANGE_DEBOUNCE_MS = 150;

const SURFACE_DIRS = new Set(["paywalls", "funnels"]);

type WatchedProject = { superwallDir: string; root: string };

type ProjectChange = { project: WatchedProject; configChanged: boolean };

const projectChangeOf = (
  watched: readonly WatchedProject[],
  file: string,
): ProjectChange | undefined => {
  for (const project of watched) {
    const segments = path.relative(project.superwallDir, file).split(path.sep);
    if (segments[0] === undefined || !SURFACE_DIRS.has(segments[0])) continue;
    return { project, configChanged: segments.length === 3 && segments[2] === "config.ts" };
  }
  return undefined;
};

const previewPlugin = (
  roots: readonly string[],
  watched: readonly WatchedProject[],
  viteRoot: string,
  platformStylesheet: string,
  mount: string,
  studio: StudioActions | undefined,
  appScheme: Promise<AppScheme | undefined>,
  onProjectChange: PreviewServerOptions["onProjectChange"],
): Plugin => ({
  name: "superwall:preview",
  resolveId(id) {
    if (id === VIRTUAL_PROJECT_ID) return RESOLVED_VIRTUAL_PROJECT_ID;
    return undefined;
  },
  load(id) {
    if (id === RESOLVED_VIRTUAL_PROJECT_ID) {
      return projectModule(readProjects(roots), viteRoot);
    }
    return undefined;
  },
  configureServer(server) {
    const readOriginSafeArea = createOriginSafeAreaReader();
    const pending = new Map<string, ReturnType<typeof setTimeout>>();
    server.httpServer?.once("close", () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    });
    const notify = (root: string) => {
      if (!onProjectChange) return;
      clearTimeout(pending.get(root));
      pending.set(
        root,
        setTimeout(() => {
          pending.delete(root);
          Promise.resolve()
            .then(() => onProjectChange(root))
            .catch((error: unknown) => {
              server.config.logger.error(
                `Couldn't update ${root} after a change: ${error instanceof Error ? error.message : String(error)}`,
              );
            });
        }, PROJECT_CHANGE_DEBOUNCE_MS),
      );
    };
    const invalidate = (file: string) => {
      const change = projectChangeOf(watched, file);
      if (!change) return;
      const mod = server.moduleGraph.getModuleById(RESOLVED_VIRTUAL_PROJECT_ID);
      if (mod) server.moduleGraph.invalidateModule(mod);
      server.ws.send({ type: "full-reload" });
      notify(change.project.root);
    };
    const changed = (file: string) => {
      const change = projectChangeOf(watched, file);
      if (change?.configChanged) notify(change.project.root);
    };
    server.watcher.on("add", invalidate);
    server.watcher.on("unlink", invalidate);
    server.watcher.on("addDir", invalidate);
    server.watcher.on("unlinkDir", invalidate);
    server.watcher.on("change", changed);

    return () => {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? "/").split("?")[0];

        if (url === "/__studio/project.json") {
          Promise.all([
            buildStudioProjects(readProjects(roots), undefined, { readOriginSafeArea }),
            appScheme,
          ])
            .then(([payload, scheme]) => {
              const network = server.resolvedUrls?.network[0];
              const update = studio?.update?.();
              json(res, {
                ...payload,
                capabilities: { actions: Boolean(studio) },
                ...(update === undefined ? {} : { update }),
                ...(scheme?.scheme === undefined ? {} : { scheme: scheme.scheme }),
                ...(network === undefined ? {} : { networkOrigin: new URL(network).origin }),
              });
            })
            .catch(next);
          return;
        }

        const samplesRoute = SAMPLES_ROUTE.exec(url);
        if (samplesRoute) {
          const surface = findSurface(
            readProjects(roots),
            samplesRoute[1] || undefined,
            samplesRoute[2] ?? "",
            samplesRoute[3] ?? "",
          )?.surface;
          loadSamples(studio, surface, readSamplesPlatform(req.url ?? "")).then((value) =>
            json(res, value),
          );
          return;
        }

        if (url === "/__studio/action" && req.method === "POST") {
          readBody(req)
            .then(async (body) => {
              const request = readActionRequest(body);
              const action = ACTION_NAMES.find((name) => name === request.action);
              const surface = findSurface(
                readProjects(roots),
                request.project,
                request.kind,
                request.id,
              )?.surface;
              res.setHeader("Content-Type", "application/x-ndjson");
              res.setHeader("Cache-Control", "no-store");
              const line = (value: unknown) => res.write(`${JSON.stringify(value)}\n`);

              if (!action || !surface) {
                line({ result: { ok: false, error: "Unknown action or paywall." } });
              } else if (!studio) {
                line({ result: { ok: false, error: "Actions need `superwall dev`." } });
              } else {
                const result = await studio.run(
                  action,
                  surface,
                  (step, state) => line({ step, state }),
                  { version: request.version },
                );
                line({ result });
              }
              res.end();
            })
            .catch((error: unknown) => json(res, { ok: false, error: messageOf(error) }));
          return;
        }

        const screenshot = SCREENSHOT_ROUTE.exec(url);
        if (screenshot) {
          const surface = findSurface(
            readProjects(roots),
            screenshot[1] || undefined,
            screenshot[2] ?? "",
            screenshot[3] ?? "",
          )?.surface;
          if (!surface || !studio) {
            return json(res, {});
          }
          const page = readScreenshotPage(req.url ?? "");
          listScreenshots(studio, surface)
            .then(async (shots) => {
              if (shots === undefined) return json(res, {});
              if (page === undefined) return json(res, { shots });
              const shot = shots.find((_, index) => index === page);
              if (shot === undefined)
                return json(res, { unreachable: "The capture has no such page" });
              const image = await fetch(shot.url);
              if (!image.ok) {
                return json(res, { unreachable: `Screenshot host answered ${image.status}` });
              }
              res.setHeader("Content-Type", image.headers.get("content-type") ?? "image/png");
              res.setHeader(
                "Content-Disposition",
                `attachment; filename="${surface.id}-${String(page + 1)}.png"`,
              );
              res.setHeader("Cache-Control", "no-store");
              res.end(Buffer.from(await image.arrayBuffer()));
            })
            .catch((error: unknown) => json(res, { unreachable: messageOf(error) }));
          return;
        }

        const status = STATUS_ROUTE.exec(url);
        if (status) {
          const surface = findSurface(
            readProjects(roots),
            status[1] || undefined,
            status[2] ?? "",
            status[3] ?? "",
          )?.surface;
          if (!surface || !studio) {
            return json(res, {});
          }
          studio
            .status(surface)
            .then((value) => json(res, value))
            .catch((error: unknown) => json(res, { unreachable: messageOf(error) }));
          return;
        }

        if (url === "/device/manifest.json") {
          const entries = readProjects(roots);
          const manifest = buildDeviceManifest(
            entries.map((entry) => ({
              slug: entry.slug,
              surfaces: entry.project.surfaces,
              lock: readLock(entry.project.superwallDir),
            })),
          );
          refreshIdentifiers(entries, studio);
          buildStudioProjects(entries)
            .then((payload) => {
              const details = surfaceDetailsFrom(payload.surfaces);
              json(
                res,
                attachSurfaceDetails(attachIdentifiers(manifest, identifierCache), details),
              );
            })
            .catch(next);
          return;
        }

        const original = ORIGINAL_ROUTE.exec(url);
        if (original) {
          const found = findSurface(
            readProjects(roots),
            original[1] || undefined,
            original[2] ?? "",
            original[3] ?? "",
          );
          const origin =
            found &&
            originOf(
              readLock(found.entry.project.superwallDir),
              found.surface.kind,
              found.surface.id,
            );
          const file =
            found && origin && isScreenOrigin(origin) && origin.screenshot
              ? path.resolve(found.surface.dir, origin.screenshot)
              : undefined;
          const inside =
            file !== undefined &&
            found !== undefined &&
            path.dirname(file) === path.resolve(found.surface.dir);
          if (file === undefined || !inside || !fs.existsSync(file)) {
            res.statusCode = 404;
            res.end("No original screenshot");
            return;
          }
          res.setHeader("Content-Type", STATIC_TYPES[path.extname(file)] ?? "image/png");
          res.setHeader("Cache-Control", "no-store");
          res.end(fs.readFileSync(file));
          return;
        }

        const preview = PREVIEW_ROUTE.exec(url);
        if (preview) {
          const surface = findSurface(
            readProjects(roots),
            preview[1] || undefined,
            preview[2] ?? "",
            preview[3] ?? "",
          )?.surface;
          if (!surface) {
            res.statusCode = 404;
            res.end(`No ${preview[2]} named "${preview[3]}"`);
            return;
          }
          previewDocument(surface, platformStylesheet, mount)
            .then((document) => server.transformIndexHtml(url, document))
            .then((html) => {
              res.setHeader("Content-Type", "text/html");
              res.end(html);
            })
            .catch(next);
          return;
        }

        const isStudioRoute =
          url === "/" || url === "/device" || url === "/device/" || STUDIO_ROUTE.test(url);
        const isStudioAsset = url.startsWith(STUDIO_ASSET_PREFIX);
        if (!isStudioRoute && !isStudioAsset) {
          next();
          return;
        }

        const dist = studioDistDir();
        if (!dist) {
          res.statusCode = 503;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(STUDIO_MISSING);
          return;
        }

        const file = isStudioAsset
          ? path.join(dist, url.slice(STUDIO_ASSET_PREFIX.length))
          : path.join(dist, "index.html");
        if (!path.resolve(file).startsWith(path.resolve(dist)) || !fs.existsSync(file)) {
          res.statusCode = 404;
          res.end("Not found");
          return;
        }

        res.setHeader(
          "Content-Type",
          STATIC_TYPES[path.extname(file)] ?? "application/octet-stream",
        );
        res.end(fs.readFileSync(file));
      });
    };
  },
});

export type PreviewServerOptions = {
  port: number;
  host?: string;
  platformStylesheet?: string;
  studio?: StudioActions;
  onProjectChange?: (root: string) => void | Promise<void>;
};

export const startPreviewServer = async (
  projectRoots: string | readonly string[],
  options: PreviewServerOptions,
): Promise<ViteDevServer> => {
  const requested = (typeof projectRoots === "string" ? [projectRoots] : [...projectRoots]).map(
    (root) => path.resolve(root),
  );
  const aliases = aliasColonPaths([...requested, frameworkDir, viteClientDir]);
  const roots = requested.map(aliases.toAlias);
  const framework = aliases.toAlias(frameworkDir);
  const viteClient = aliases.toAlias(viteClientDir);
  const mount = aliases.toAlias(previewMount);
  const projects = readProjects(roots);
  const first = projects[0];
  if (!first) throw new Error("startPreviewServer needs at least one project directory.");

  const appScheme = Promise.resolve(options.studio?.appScheme?.()).catch(() => undefined);
  refreshIdentifiers(projects, options.studio);

  const viteRoot = first.project.superwallDir;
  const postcss = postcssSearchDir(projects);
  const resolvable = resolvableFrom(viteRoot);

  const server = await createServer({
    configFile: false,
    envFile: false,
    root: viteRoot,
    appType: "custom",
    logLevel: "warn",
    ...(postcss === undefined ? {} : { css: { postcss } }),
    assetsInclude: EXTRA_ASSET_TYPES.map((extension) => `**/*.${extension}`),
    esbuild: { jsx: "automatic", jsxImportSource: "react" },
    plugins: [
      colonAliasPlugin(aliases, viteClientFiles),
      react(),
      previewPlugin(
        projects.map((one) => one.project.root),
        projects.map((one, index) => ({
          superwallDir: one.project.superwallDir,
          root: requested[index] ?? one.project.root,
        })),
        viteRoot,
        options.platformStylesheet ?? PLATFORM_STYLESHEET_URL,
        mount,
        options.studio,
        appScheme,
        options.onProjectChange,
      ),
    ],
    resolve: {
      dedupe: ["react", "react-dom", "superwall"],
      alias: {
        "@": first.project.superwallDir,
      },
    },
    optimizeDeps: {
      include: [
        "react",
        "react-dom",
        "react-dom/client",
        "superwall > @superwall/runtime > @superwall/protocol > zod",
        "superwall > @stripe/react-stripe-js",
        "superwall > @stripe/stripe-js/pure",
        ...projects
          .flatMap((one) => projectDependencies(one.project.superwallDir))
          .filter(resolvable),
      ],
      exclude: ["superwall", "@superwall/runtime", "@superwall/protocol", "@superwall/studio"],
    },
    server: {
      port: options.port,
      strictPort: false,
      host: options.host ?? "0.0.0.0",
      fs: {
        allow: [
          ...projects.map((one) => one.project.root),
          framework,
          ...(viteClient === viteClientDir ? [] : [viteClient]),
          searchForWorkspaceRoot(first.project.superwallDir),
        ],
      },
    },
  });
  await server.listen();
  return server;
};
