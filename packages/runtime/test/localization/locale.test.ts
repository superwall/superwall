import { describe, expect, it } from "vitest";
import { resolveLocale } from "../../src/localization";

const localization = {
  defaultLocale: "en",
  messages: {
    en: { plain: "Plain" },
    de: { plain: "Schlicht" },
    "pt-BR": { plain: "Simples" },
  },
};

describe("resolveLocale", () => {
  it("matches exact locales, case- and separator-insensitively", () => {
    expect(resolveLocale("de", localization)).toBe("de");
    expect(resolveLocale("de_DE", localization)).toBe("de");
    expect(resolveLocale("pt_BR", localization)).toBe("pt-BR");
    expect(resolveLocale("PT-br", localization)).toBe("pt-BR");
  });

  it("falls back from region to language to default", () => {
    expect(resolveLocale("de_AT", localization)).toBe("de");
    expect(resolveLocale("fr_FR", localization)).toBe("en");
  });

  it("handles missing input and missing catalogs", () => {
    expect(resolveLocale(undefined, localization)).toBe("en");
    expect(resolveLocale("de", undefined)).toBe("en");
    expect(resolveLocale("de", { defaultLocale: "es" })).toBe("es");
    expect(resolveLocale("-", localization)).toBe("en");
  });

  it("maps legacy Android language codes to their modern catalogs", () => {
    const catalogs = {
      defaultLocale: "en",
      messages: { en: {}, id: {}, "he-IL": {}, he: {}, yi: {} },
    };
    expect(resolveLocale("in_ID", catalogs)).toBe("id");
    expect(resolveLocale("in-ID", catalogs)).toBe("id");
    expect(resolveLocale("in", catalogs)).toBe("id");
    expect(resolveLocale("iw_IL", catalogs)).toBe("he-IL");
    expect(resolveLocale("iw", catalogs)).toBe("he");
    expect(resolveLocale("ji", catalogs)).toBe("yi");
    expect(resolveLocale("in_ID", { defaultLocale: "en", messages: { en: {}, "id-ID": {} } })).toBe(
      "id-ID",
    );
  });

  it("matches catalogs keyed with a legacy code from either code", () => {
    const catalogs = { defaultLocale: "en", messages: { en: {}, in: {}, "iw-IL": {} } };
    expect(resolveLocale("in_ID", catalogs)).toBe("in");
    expect(resolveLocale("id-ID", catalogs)).toBe("in");
    expect(resolveLocale("he_IL", catalogs)).toBe("iw-IL");
  });

  it("prefers the modern key when both the legacy and modern catalogs exist", () => {
    expect(resolveLocale("in_ID", { defaultLocale: "en", messages: { in: {}, id: {} } })).toBe(
      "id",
    );
    expect(resolveLocale("in_ID", { defaultLocale: "en", messages: { id: {}, in: {} } })).toBe(
      "id",
    );
  });

  it("falls back between nb and no when the exact catalog is absent", () => {
    expect(resolveLocale("nb_NO", { defaultLocale: "en", messages: { en: {}, no: {} } })).toBe(
      "no",
    );
    expect(resolveLocale("no", { defaultLocale: "en", messages: { en: {}, nb: {} } })).toBe("nb");
    expect(resolveLocale("nb_NO", { defaultLocale: "en", messages: { no: {}, nb: {} } })).toBe(
      "nb",
    );
    expect(resolveLocale("no_NO", { defaultLocale: "en", messages: { nb: {}, no: {} } })).toBe(
      "no",
    );
  });

  it("infers the Chinese script for script-named catalogs", () => {
    const catalogs = {
      defaultLocale: "en",
      messages: { en: {}, "zh-Hant": {}, "zh-Hans": {}, "pt-BR": {}, "pt-PT": {} },
    };
    for (const locale of ["zh_TW", "zh-TW", "zh_HK", "zh-MO"]) {
      expect(resolveLocale(locale, catalogs)).toBe("zh-Hant");
    }
    for (const locale of ["zh_CN", "zh-SG", "zh"]) {
      expect(resolveLocale(locale, catalogs)).toBe("zh-Hans");
    }
    for (const locale of ["zh-Hant-TW", "zh_Hant_TW", "zh-Hant_HK"]) {
      expect(resolveLocale(locale, catalogs)).toBe("zh-Hant");
    }
    expect(resolveLocale("zh-Hans-CN", catalogs)).toBe("zh-Hans");
    expect(resolveLocale("pt", catalogs)).toBe("pt-BR");
    expect(resolveLocale("pt_PT", catalogs)).toBe("pt-PT");
  });

  it("reaches region-named Chinese catalogs from script-qualified locales", () => {
    const catalogs = {
      defaultLocale: "en",
      messages: { en: {}, "zh-TW": {}, "zh-CN": {}, "pt-BR": {} },
    };
    expect(resolveLocale("zh-Hant-TW", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh-Hant_HK", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh_HK", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh-Hans-CN", catalogs)).toBe("zh-CN");
    expect(resolveLocale("zh-Hans_SG", catalogs)).toBe("zh-CN");
    expect(resolveLocale("zh-Hant", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh", catalogs)).toBe("zh-CN");
    expect(resolveLocale("pt", catalogs)).toBe("pt-BR");
    expect(resolveLocale("pt_PT", catalogs)).toBe("pt-BR");
  });

  it("never crosses Chinese scripts", () => {
    expect(resolveLocale("zh_CN", { defaultLocale: "en", messages: { en: {}, "zh-TW": {} } })).toBe(
      "en",
    );
    expect(
      resolveLocale("zh_TW", { defaultLocale: "en", messages: { en: {}, "zh-Hans": {} } }),
    ).toBe("en");
  });

  it("keeps an explicit script over the script its region implies", () => {
    const catalogs = { defaultLocale: "en", messages: { en: {}, "zh-TW": {}, "zh-CN": {} } };
    expect(resolveLocale("zh-Hant-CN", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh-Hans-TW", catalogs)).toBe("zh-CN");
    expect(resolveLocale("zh-Hans_HK", catalogs)).toBe("zh-CN");
    expect(
      resolveLocale("zh-Hant-CN", { defaultLocale: "en", messages: { en: {}, "zh-CN": {} } }),
    ).toBe("en");
  });

  it("prefers the most specific catalog over inferred ones", () => {
    const catalogs = {
      defaultLocale: "en",
      messages: { en: {}, zh: {}, "zh-TW": {}, "zh-Hant": {}, "zh-Hant-HK": {}, "zh-Hans": {} },
    };
    expect(resolveLocale("zh_TW", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh_HK", catalogs)).toBe("zh-Hant-HK");
    expect(resolveLocale("zh-Hant-TW", catalogs)).toBe("zh-Hant");
    expect(resolveLocale("zh_MO", catalogs)).toBe("zh-Hant");
    expect(resolveLocale("zh_CN", catalogs)).toBe("zh-Hans");
    expect(resolveLocale("zh_CN", { defaultLocale: "en", messages: { en: {}, zh: {} } })).toBe(
      "zh",
    );
    expect(resolveLocale("pt", { defaultLocale: "en", messages: { pt: {}, "pt-BR": {} } })).toBe(
      "pt",
    );
  });

  it("reaches a Traditional regional catalog before a bare zh catalog", () => {
    const catalogs = { defaultLocale: "en", messages: { en: {}, zh: {}, "zh-TW": {} } };
    expect(resolveLocale("zh_HK", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh-MO", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh-Hant", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh-Hant_HK", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh_TW", catalogs)).toBe("zh-TW");
    expect(resolveLocale("zh", catalogs)).toBe("zh");
    expect(resolveLocale("zh_CN", catalogs)).toBe("zh");
    expect(resolveLocale("zh-Hans", catalogs)).toBe("zh");
    expect(resolveLocale("zh_SG", { defaultLocale: "en", messages: { zh: {}, "zh-CN": {} } })).toBe(
      "zh",
    );
    expect(resolveLocale("zh_HK", { defaultLocale: "en", messages: { en: {}, zh: {} } })).toBe(
      "zh",
    );
  });

  it("ignores subtags that are neither a script nor a region", () => {
    expect(resolveLocale("de-1996", localization)).toBe("de");
    expect(resolveLocale("de-419", { defaultLocale: "en", messages: { "de-419": {} } })).toBe(
      "de-419",
    );
  });
});
