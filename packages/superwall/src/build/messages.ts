import * as fs from "node:fs";
import * as path from "node:path";
import { createTranslator, type SuperwallMessages } from "@superwall/runtime";
import { importDefault } from "../config/load";
import { mergeMessages } from "../config/messages";
import type { PaywallDefinition } from "../config/paywall";
import type { DiscoveredSurface, Project } from "../discover";

export type MessageKeyUse = { key: string; file: string; line: number };

const T_CALL = /(?<![\w$])t\(\s*(["'`])([A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)+)\1\s*[,)]/g;
const COMMENT_LINE = /^\s*(?:\/\/|\/?\*)/;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const SKIPPED_DIRS = new Set(["messages", "node_modules"]);

export const dottedKeysIn = (source: string): { key: string; line: number }[] =>
  [...source.matchAll(T_CALL)].flatMap((match) => {
    const before = source.slice(0, match.index);
    if (COMMENT_LINE.test(before.slice(before.lastIndexOf("\n") + 1))) return [];
    return [{ key: match[2]!, line: before.split("\n").length }];
  });

export const sourceFilesOf = (dir: string): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .toSorted((a, b) => Number(a.name > b.name) - Number(a.name < b.name))
    .flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sourceFilesOf(file);
      return SOURCE_FILE.test(entry.name) ? [file] : [];
    });

export const messageKeyUses = (surface: Pick<DiscoveredSurface, "dir">): MessageKeyUse[] =>
  sourceFilesOf(surface.dir).flatMap((file) =>
    dottedKeysIn(fs.readFileSync(file, "utf8")).map((use) => ({ ...use, file })),
  );

export const missingMessageKeys = (
  uses: readonly MessageKeyUse[],
  catalog: SuperwallMessages,
): MessageKeyUse[] => {
  const { t } = createTranslator({ defaultLocale: "_", messages: { _: catalog } }, "_");
  const seen = new Set<string>();
  return uses.filter((use) => {
    if (seen.has(use.key)) return false;
    seen.add(use.key);
    return t(use.key) === use.key;
  });
};

export type LocaleCatalogs =
  | { defaultLocale: string; messages: Record<string, SuperwallMessages> }
  | { unreadable: string };

export const localeCatalogs = async (
  project: Pick<Project, "sharedMessages">,
  surface: Pick<DiscoveredSurface, "messages">,
  definition: PaywallDefinition | undefined,
  load: <T>(file: string | undefined) => Promise<T | undefined> = importDefault,
  only?: string,
): Promise<LocaleCatalogs> => {
  const defaultLocale = definition?.localization?.defaultLocale ?? "en";
  const messages: Record<string, SuperwallMessages> = { [defaultLocale]: {} };
  for (const entry of [...project.sharedMessages, ...surface.messages]) {
    if (only !== undefined && entry.locale !== only) continue;
    const loaded = await load<SuperwallMessages>(entry.file);
    if (loaded === undefined) return { unreadable: entry.file };
    messages[entry.locale] = mergeMessages(messages[entry.locale] ?? {}, loaded);
  }
  for (const [locale, inline] of Object.entries(definition?.localization?.messages ?? {})) {
    if (only !== undefined && locale !== only) continue;
    messages[locale] = mergeMessages(messages[locale] ?? {}, inline);
  }
  return { defaultLocale, messages };
};

export type DefaultLocaleCatalog =
  | { defaultLocale: string; catalog: SuperwallMessages }
  | { unreadable: string };

export const defaultLocaleCatalog = async (
  project: Pick<Project, "sharedMessages">,
  surface: Pick<DiscoveredSurface, "messages">,
  definition: PaywallDefinition | undefined,
  load: <T>(file: string | undefined) => Promise<T | undefined> = importDefault,
): Promise<DefaultLocaleCatalog> => {
  const defaultLocale = definition?.localization?.defaultLocale ?? "en";
  const loaded = await localeCatalogs(project, surface, definition, load, defaultLocale);
  if ("unreadable" in loaded) return loaded;
  return { defaultLocale, catalog: loaded.messages[defaultLocale] ?? {} };
};

export const missingMessageWarnings = async (
  project: Pick<Project, "sharedMessages" | "superwallDir">,
  surface: Pick<DiscoveredSurface, "kind" | "id" | "dir" | "messages">,
  definition: PaywallDefinition | undefined,
  load: <T>(file: string | undefined) => Promise<T | undefined> = importDefault,
): Promise<string[]> => {
  const uses = messageKeyUses(surface);
  if (uses.length === 0) return [];
  const loaded = await defaultLocaleCatalog(project, surface, definition, load);
  if ("unreadable" in loaded)
    return [
      `${surface.kind}s/${surface.id}: could not load ${path.relative(project.superwallDir, loaded.unreadable)} to check its t() keys, so missing messages are not reported`,
    ];
  return missingMessageKeys(uses, loaded.catalog).map(
    (use) =>
      `${surface.kind}s/${surface.id}: t("${use.key}") in ${path.relative(project.superwallDir, use.file)}:${use.line} has no message in the default locale (${loaded.defaultLocale}), so it renders as "${use.key}"`,
  );
};
