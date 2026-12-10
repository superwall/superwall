import { afterEach, describe, expect, it, vi } from "vitest";
import { languageTag, localeDirection } from "../../src/localization";

const RTL = [
  "ar",
  "ar-EG",
  "he",
  "iw",
  "fa-IR",
  "ur_PK",
  "ps",
  "ckb",
  "yi",
  "az-Arab",
  "pa_Arab_PK",
];
const LTR = ["en", "en_US", "de-DE", "zh-Hant-TW", "ja", "sd-Deva", "tr"];

describe("languageTag", () => {
  it("turns underscores into hyphens and trims", () => {
    expect(languageTag("ur_PK")).toBe("ur-PK");
    expect(languageTag(" zh_Hant_TW ")).toBe("zh-Hant-TW");
    expect(languageTag("en")).toBe("en");
  });
});

describe("localeDirection with Intl text info", () => {
  it.each(RTL)("%s is right to left", (locale) => {
    expect(localeDirection(locale)).toBe("rtl");
  });

  it.each(LTR)("%s is left to right", (locale) => {
    expect(localeDirection(locale)).toBe("ltr");
  });
});

describe("localeDirection without Intl text info", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const withoutTextInfo = () => {
    const Plain = class {
      constructor(tag: string) {
        if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(tag)) throw new RangeError("invalid");
      }
    };
    vi.stubGlobal("Intl", { ...Intl, Locale: Plain });
  };

  it.each(RTL)("%s is right to left from the language list", (locale) => {
    withoutTextInfo();
    expect(localeDirection(locale)).toBe("rtl");
  });

  it.each(LTR)("%s is left to right from the language list", (locale) => {
    withoutTextInfo();
    expect(localeDirection(locale)).toBe("ltr");
  });

  it("falls back to the list when Intl.Locale is missing", () => {
    vi.stubGlobal("Intl", { ...Intl, Locale: undefined });
    expect(localeDirection("he_IL")).toBe("rtl");
    expect(localeDirection("fr")).toBe("ltr");
  });

  it("falls back to the list when Intl.Locale rejects the tag", () => {
    withoutTextInfo();
    expect(localeDirection("ar-!!")).toBe("rtl");
    expect(localeDirection("")).toBe("ltr");
  });

  it("reads getTextInfo() where the engine has the method form", () => {
    const Method = class {
      getTextInfo() {
        return { direction: "rtl" };
      }
    };
    vi.stubGlobal("Intl", { ...Intl, Locale: Method });
    expect(localeDirection("xx")).toBe("rtl");
  });

  it("lets an explicit script win over a wrong Intl answer", () => {
    const Wrong = class {
      textInfo = { direction: "ltr" };
    };
    vi.stubGlobal("Intl", { ...Intl, Locale: Wrong });
    expect(localeDirection("az-Arab")).toBe("rtl");
    expect(localeDirection("ks_Arab_IN")).toBe("rtl");
    const Inverted = class {
      textInfo = { direction: "rtl" };
    };
    vi.stubGlobal("Intl", { ...Intl, Locale: Inverted });
    expect(localeDirection("sd-Deva")).toBe("ltr");
    expect(localeDirection("ar")).toBe("rtl");
  });
});
