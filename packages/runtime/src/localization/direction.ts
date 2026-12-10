import { canonicalLanguage, localeScript } from "./locale";

export type TextDirection = "ltr" | "rtl";

const RTL_LANGUAGES = new Set([
  "ar",
  "arc",
  "ckb",
  "dv",
  "fa",
  "he",
  "ks",
  "nqo",
  "ps",
  "sd",
  "syr",
  "ug",
  "ur",
  "yi",
]);

const RTL_SCRIPTS = new Set(["adlm", "arab", "hebr", "nkoo", "rohg", "syrc", "thaa"]);

type TextInfoLocale = Intl.Locale & {
  textInfo?: { direction?: string };
  getTextInfo?: () => { direction?: string };
};

export const languageTag = (locale: string): string => locale.trim().replace(/_/g, "-");

const intlDirection = (tag: string): TextDirection | undefined => {
  if (typeof Intl.Locale !== "function") return undefined;
  let parsed: TextInfoLocale;
  try {
    parsed = new Intl.Locale(tag) as TextInfoLocale;
  } catch {
    return undefined;
  }
  const direction = (parsed.getTextInfo?.() ?? parsed.textInfo)?.direction;
  return direction === "rtl" || direction === "ltr" ? direction : undefined;
};

const listedDirection = (tag: string): TextDirection => {
  const script = localeScript(tag);
  if (script !== undefined) {
    return RTL_SCRIPTS.has(script) ? "rtl" : "ltr";
  }
  const [language = ""] = tag.toLowerCase().split("-");
  return RTL_LANGUAGES.has(canonicalLanguage(language)) ? "rtl" : "ltr";
};

export const localeDirection = (locale: string): TextDirection => {
  const tag = languageTag(locale);
  return intlDirection(tag) ?? listedDirection(tag);
};
