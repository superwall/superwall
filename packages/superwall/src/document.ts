import {
  backgroundOf,
  configFor,
  type ResolvedBackground,
  type SuperwallConfig,
  type SuperwallDeviceVariables,
  type SuperwallPlatform,
  type SuperwallResolvedConfig,
} from "@superwall/runtime";
import { cutoutOf, idiomOf, modelOf, platformOf } from "./device";
import type { SuperwallHost } from "./host";

export const SUPERWALL_GENERATION = 5;

export type DocumentPresentation = "fullscreen" | "modal" | "drawer" | "popup";

const presentationOf = (config: SuperwallResolvedConfig | undefined): DocumentPresentation => {
  const style = config?.presentation?.style;
  return style === "modal" || style === "drawer" || style === "popup" ? style : "fullscreen";
};

export const documentAttributes = (
  authored: SuperwallConfig | undefined,
  platform?: SuperwallPlatform,
): Record<string, string> => {
  const config = configFor(authored, platform);
  return {
    "data-sw-generation": String(SUPERWALL_GENERATION),
    "data-sw-scroll": String(config?.scrollEnabled ?? true),
    "data-sw-presentation": presentationOf(config),
  };
};

export const HOST_ATTRIBUTE_NAMES = [
  "data-sw-platform",
  "data-sw-idiom",
  "data-sw-cutout",
] as const;

export const hostAttributes = (
  device: SuperwallDeviceVariables,
  host: SuperwallHost,
): Record<(typeof HOST_ATTRIBUTE_NAMES)[number], string | undefined> =>
  host === "web-teleport"
    ? { "data-sw-platform": "web", "data-sw-idiom": undefined, "data-sw-cutout": undefined }
    : {
        "data-sw-platform": platformOf(device),
        "data-sw-idiom": idiomOf(device),
        "data-sw-cutout": cutoutOf(modelOf(device)),
      };

export const PLATFORM_STYLESHEET_URL = "https://api.superwall.com/runtime/live.css";

export const ROUTE_ASSETS_ID = "sw-route-assets";

export const TELEPORT_BOOT_META = "sw-teleport-boot";
export const TELEPORT_PAGES_META = "sw-teleport-pages";
export const PRERENDER_ATTRIBUTE = "data-sw-prerender";

export const withTeleportPages = (html: string, locales: readonly string[]): string => {
  if (locales.length === 0) return html;
  const tag = `<meta name="${TELEPORT_PAGES_META}" content="${locales.join(" ")}">`;
  const boot = new RegExp(`<meta name="${TELEPORT_BOOT_META}"[^>]*>`).exec(html);
  if (boot !== null) {
    const end = boot.index + boot[0].length;
    return `${html.slice(0, end)}${tag}${html.slice(end)}`;
  }
  return html.replace(/<head[^>]*>/i, (head) => `${head}${tag}`);
};

const MODULE_SCRIPT = /<script type="module"[^>]*>[\s\S]*?<\/script>/g;

export const withModuleScriptsLast = (html: string): string => {
  const scripts = html.match(MODULE_SCRIPT);
  if (scripts === null) return html;
  const rest = html.replace(MODULE_SCRIPT, "");
  const end = rest.lastIndexOf("</body>");
  if (end < 0) return html;
  return `${rest.slice(0, end)}${scripts.join("")}${rest.slice(end)}`;
};

export const VIEWPORT =
  "width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover";

export const VIEWPORT_FIT_GUARD = `new MutationObserver((records) => records.forEach((record) => record.addedNodes.forEach((node) => { if (node.nodeName === "META" && node.name === "viewport" && !/viewport-fit/.test(node.content)) node.content += ", viewport-fit=cover"; }))).observe(document.head, { childList: true });`;

export const colorSchemeScript = (background: ResolvedBackground | undefined): string => {
  const dark = background === undefined ? "" : JSON.stringify(background.dark ?? background.light);
  const paint = dark === "" ? "" : `if (dark) root.style.backgroundColor = ${dark};`;
  return `(() => { try { const root = document.documentElement; const reported = String(window.__SW_TELEPORT__?.variables?.deviceProperties?.interfaceStyle ?? "").toLowerCase(); const dark = reported === "dark" || (reported !== "light" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches); root.classList.add(dark ? "dark" : "light"); root.style.colorScheme = dark ? "dark" : "light"; ${paint} } catch {} })();`;
};

export type DocumentOptions = {
  title: string;
  config: SuperwallConfig;
  entry: string;
  platform?: SuperwallPlatform;
};

export const renderDocument = ({ title, config, entry, platform }: DocumentOptions): string => {
  const attributes = Object.entries(documentAttributes(config, platform))
    .map(([name, value]) => ` ${name}="${value}"`)
    .join("");

  const background = backgroundOf(configFor(config, platform)?.background);
  const style = background ? ` style="background-color:${background.light}"` : "";

  return `<!doctype html>
<html${attributes}${style}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="${VIEWPORT}" />
    <meta name="${TELEPORT_BOOT_META}" content="1" />
    <script>${VIEWPORT_FIT_GUARD}</script>
    <script>${colorSchemeScript(background)}</script>
    <title>${title}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${entry}"></script>
  </body>
</html>`;
};

export const injectPlatformLayer = (html: string, stylesheetUrl: string): string => {
  const tag = `<link rel="stylesheet" href="${stylesheetUrl}">`;

  const head = /<head[^>]*>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    return `${html.slice(0, at)}${tag}${html.slice(at)}`;
  }

  const root = /<html[^>]*>/i.exec(html);
  if (root) {
    const at = root.index + root[0].length;
    return `${html.slice(0, at)}<head>${tag}</head>${html.slice(at)}`;
  }

  return `${tag}${html}`;
};
