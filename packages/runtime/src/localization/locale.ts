import type { SuperwallLocalizationConfig } from "../config/localization";

const legacyLanguages: Record<string, string> = { in: "id", iw: "he", ji: "yi" };

const languageAliases: Record<string, string> = { nb: "no", no: "nb" };

export const canonicalLanguage = (language: string): string => {
  const lower = language.toLowerCase();
  return legacyLanguages[lower] ?? lower;
};

const canonicalLocale = (locale: string): string => {
  const [language = "", ...rest] = locale.replace(/_/g, "-").split("-");
  return [canonicalLanguage(language), ...rest].join("-").toLowerCase();
};

const likelyScripts: Record<string, { script: string; byRegion: Record<string, string> }> = {
  zh: { script: "hans", byRegion: { tw: "hant", hk: "hant", mo: "hant" } },
};

const likelyRegions: Record<string, string> = { "zh-hant": "tw", "zh-hans": "cn", pt: "br" };

const parseLocale = (locale: string) => {
  const [rawLanguage = "", ...subtags] = locale.replace(/_/g, "-").toLowerCase().split("-");
  let index = 0;
  const script = /^[a-z]{4}$/.test(subtags[index] ?? "") ? subtags[index++] : undefined;
  const region = /^([a-z]{2}|\d{3})$/.test(subtags[index] ?? "") ? subtags[index] : undefined;
  return { language: canonicalLanguage(rawLanguage), script, region };
};

export const localeScript = (locale: string): string | undefined => {
  const { language, script, region } = parseLocale(locale);
  if (script) return script;
  const likely = likelyScripts[language];
  return likely && ((region && likely.byRegion[region]) || likely.script);
};

const localeCandidates = (locale: string): string[] => {
  const { language, script, region } = parseLocale(locale);
  if (!language) return [];
  const candidates: string[] = [];
  if (script && region) candidates.push(`${language}-${script}-${region}`);
  if (script) candidates.push(`${language}-${script}`);
  const regionScript = region ? localeScript(`${language}-${region}`) : undefined;
  if (region && !(script && regionScript && regionScript !== script)) {
    candidates.push(`${language}-${region}`);
  }
  const inferred = script ? undefined : localeScript(locale);
  if (inferred && region) candidates.push(`${language}-${inferred}-${region}`);
  if (inferred) candidates.push(`${language}-${inferred}`);
  const effectiveScript = script ?? inferred;
  const likelyRegion = likelyRegions[effectiveScript ? `${language}-${effectiveScript}` : language];
  const regional =
    likelyRegion && likelyRegion !== region ? `${language}-${likelyRegion}` : undefined;
  const minorityScript = effectiveScript && effectiveScript !== likelyScripts[language]?.script;
  if (regional && minorityScript) candidates.push(regional);
  candidates.push(language);
  if (regional && !minorityScript) candidates.push(regional);
  const alias = languageAliases[language];
  if (alias) candidates.push(alias);
  return candidates;
};

export const resolveLocale = (
  requested: string | undefined,
  localization: SuperwallLocalizationConfig | undefined,
): string => {
  const defaultLocale = localization?.defaultLocale ?? "en";
  const messages = localization?.messages;
  if (!requested || !messages) return defaultLocale;

  const available = new Map<string, string>();
  for (const key of Object.keys(messages)) {
    const canonical = canonicalLocale(key);
    if (!available.has(canonical) || canonical === key.toLowerCase().replace(/_/g, "-")) {
      available.set(canonical, key);
    }
  }
  for (const candidate of localeCandidates(requested)) {
    const match = available.get(candidate);
    if (match) return match;
  }
  return defaultLocale;
};
