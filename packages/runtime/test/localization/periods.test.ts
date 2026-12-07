import { describe, expect, it } from "vitest";
import { resolveLocale } from "../../src/localization/locale";
import { getLocalizedPeriod, languageCandidates } from "../../src/localization/periods";

describe("languageCandidates", () => {
  it("produces the table's underscore keys: full locale, then language", () => {
    expect(languageCandidates("de-DE")).toEqual(["de_DE", "de"]);
    expect(languageCandidates("pt_BR")).toEqual(["pt_BR", "pt"]);
    expect(languageCandidates("es")).toEqual(["es"]);
    expect(languageCandidates(undefined)).toEqual(["en"]);
    expect(languageCandidates("_ID")).toEqual(["_ID"]);
  });

  it("adds the modern code after the raw one for legacy Android language codes", () => {
    expect(languageCandidates("in_ID")).toEqual(["in_ID", "in", "id_ID", "id"]);
    expect(languageCandidates("in-ID")).toEqual(["in_ID", "in", "id_ID", "id"]);
    expect(languageCandidates("iw_IL")).toEqual(["iw_IL", "iw", "he_IL", "he"]);
    expect(languageCandidates("ji")).toEqual(["ji", "yi"]);
    expect(languageCandidates("id_ID")).toEqual(["id_ID", "id"]);
  });

  it("adds the explicit or inferred script before the bare language", () => {
    expect(languageCandidates("zh_TW")).toEqual(["zh_TW", "zh-Hant", "zh"]);
    expect(languageCandidates("zh-HK")).toEqual(["zh_HK", "zh-Hant", "zh"]);
    expect(languageCandidates("zh_CN")).toEqual(["zh_CN", "zh-Hans", "zh"]);
    expect(languageCandidates("zh")).toEqual(["zh-Hans", "zh"]);
    expect(languageCandidates("zh-Hant_TW")).toEqual(["zh_Hant_TW", "zh-Hant", "zh"]);
    expect(languageCandidates("ko-Kore-KR")).toEqual(["ko_Kore_KR", "ko-Kore", "ko"]);
  });

  it("translates periods in Traditional and Simplified Chinese by device region", () => {
    expect(getLocalizedPeriod("week", languageCandidates("zh_TW"))).toBe("週");
    expect(getLocalizedPeriod("weekly", languageCandidates("zh_HK"))).toBe("每週");
    expect(getLocalizedPeriod("week", languageCandidates("zh-Hant_TW"))).toBe("週");
    expect(getLocalizedPeriod("week", languageCandidates("zh_CN"))).toBe("周");
  });

  it("picks period labels in the same script as the copy catalog", () => {
    const localization = { defaultLocale: "en", messages: { en: {}, zh: {}, "zh-TW": {} } };
    for (const [device, copy, week] of [
      ["zh_HK", "zh-TW", "週"],
      ["zh-Hant", "zh-TW", "週"],
      ["zh_TW", "zh-TW", "週"],
      ["zh_CN", "zh", "周"],
      ["zh", "zh", "周"],
    ]) {
      expect(resolveLocale(device, localization)).toBe(copy);
      expect(getLocalizedPeriod("week", languageCandidates(device))).toBe(week);
    }
    const regional = { defaultLocale: "en", messages: { en: {}, "zh-TW": {}, "zh-CN": {} } };
    for (const [device, copy, week] of [
      ["zh-Hant-CN", "zh-TW", "週"],
      ["zh-Hans-TW", "zh-CN", "周"],
    ]) {
      expect(resolveLocale(device, regional)).toBe(copy);
      expect(getLocalizedPeriod("week", languageCandidates(device))).toBe(week);
    }
  });

  it("translates periods in Indonesian and Hebrew for legacy-coded devices", () => {
    expect(getLocalizedPeriod("year", languageCandidates("in_ID"))).toBe("tahun");
    expect(getLocalizedPeriod("year", languageCandidates("iw_IL"))).toBe("שנה");
  });
});

describe("getLocalizedPeriod", () => {
  it("translates table periods for the first language that has them", () => {
    expect(getLocalizedPeriod("year", ["es"])).toBe("año");
    expect(getLocalizedPeriod("yearly", ["pt_BR", "pt"])).toBe("anual");
    expect(getLocalizedPeriod("month", ["xx", "es"])).toBe("mes");
  });

  it("maps an already-localized value back through its canonical key", () => {
    expect(getLocalizedPeriod("año", ["en"])).toBe("year");
  });

  it("fully localizes dynamic periodly values in supported locales", () => {
    expect(getLocalizedPeriod("every 4 week", ["fr"])).toBe("toutes les 4 semaines");
    expect(getLocalizedPeriod("every 2 month", ["fr"])).toBe("tous les 2 mois");
    expect(getLocalizedPeriod("every 3 month", ["es"])).toBe("cada 3 meses");
    expect(getLocalizedPeriod("every 2 year", ["de"])).toBe("alle 2 Jahre");
    expect(getLocalizedPeriod("every 2 month", ["it"])).toBe("ogni 2 mesi");
    expect(getLocalizedPeriod("every 2 month", ["pt"])).toBe("cada 2 meses");
  });

  it("falls back to English for unsupported dynamic periodly locales", () => {
    expect(getLocalizedPeriod("every 4 week", ["sv"])).toBe("every 4 weeks");
  });

  it("returns unknown values untouched", () => {
    expect(getLocalizedPeriod("forever", ["de"])).toBe("forever");
    expect(getLocalizedPeriod("año", ["xx"])).toBe("año");
    expect(getLocalizedPeriod("every 2 decade", ["en"])).toBe("every 2 decade");
  });

  it("localizes bare recurring counts through Intl, or by hand where Intl cannot", () => {
    expect(getLocalizedPeriod("3 week", ["de"])).toBe("3 Wochen");
    expect(getLocalizedPeriod("1 week", ["not a locale!!"])).toBe("1 week");
    expect(getLocalizedPeriod("3 weeks", ["not a locale!!"])).toBe("3 weeks");
    expect(getLocalizedPeriod("2 month", [])).toBe("2 months");
  });

  it.each([
    ["en", "quarter", "quarter"],
    ["en", "quarterly", "quarterly"],
    ["en", "3 months", "3 months"],
    ["en", "every 6 months", "every 6 months"],
    ["en", "2 weeks", "2 weeks"],
    ["en", "every 2 weeks", "every 2 weeks"],
    ["es", "quarter", "trimestre"],
    ["es", "quarterly", "trimestral"],
    ["es", "3 months", "3 meses"],
    ["es", "6 months", "6 meses"],
    ["es", "every 6 months", "cada 6 meses"],
    ["es", "2 weeks", "2 semanas"],
    ["es", "every 2 weeks", "cada 2 semanas"],
    ["de", "quarter", "quartal"],
    ["de", "quarterly", "vierteljährlich"],
    ["de", "3 months", "3 Monate"],
    ["de", "6 months", "6 monate"],
    ["de", "every 6 months", "alle 6 Monate"],
    ["de", "2 weeks", "2 Wochen"],
    ["de", "every 2 weeks", "alle 2 Wochen"],
  ])("localizes the multi-count label %s %j as %j", (language, value, expected) => {
    expect(getLocalizedPeriod(value, [language])).toBe(expected);
  });

  it("skips blank languages when choosing a periodly formatter", () => {
    expect(getLocalizedPeriod("every 2 year", ["  ", "de-AT"])).toBe("alle 2 Jahre");
  });
});
