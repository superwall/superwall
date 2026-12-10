import type { SuperwallLocalizationConfig, SuperwallMessages } from "../config/localization";

export type SuperwallTranslateValues = Record<string, string | number>;

export type SuperwallTranslator = {
  t: (key: string, values?: SuperwallTranslateValues) => string;
  locale: string;
  locales: readonly string[];
};

const lookupSegments = (
  messages: SuperwallMessages,
  segments: readonly string[],
): string | undefined => {
  for (let end = segments.length; end > 0; end -= 1) {
    const key = segments.slice(0, end).join(".");
    if (!Object.hasOwn(messages, key)) continue;
    const value = messages[key];
    if (end === segments.length) {
      if (typeof value === "string") return value;
      continue;
    }
    if (typeof value !== "object" || value === null) continue;
    const found = lookupSegments(value, segments.slice(end));
    if (found !== undefined) return found;
  }
  return undefined;
};

const lookupMessage = (messages: SuperwallMessages | undefined, key: string): string | undefined =>
  messages ? lookupSegments(messages, key.split(".")) : undefined;

const interpolate = (template: string, values: SuperwallTranslateValues = {}): string =>
  template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );

export const createTranslator = (
  localization: SuperwallLocalizationConfig | undefined,
  locale: string,
): SuperwallTranslator => {
  const messages = localization?.messages;
  const defaultLocale = localization?.defaultLocale ?? "en";
  return {
    t: (key, values) =>
      interpolate(
        lookupMessage(messages?.[locale], key) ??
          lookupMessage(messages?.[defaultLocale], key) ??
          key,
        values,
      ),
    locale,
    locales: messages ? Object.keys(messages) : [defaultLocale],
  };
};
