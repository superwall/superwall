// @vitest-environment node
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  dottedKeysIn,
  messageKeyUses,
  missingMessageKeys,
  defaultLocaleCatalog,
  localeCatalogs,
  missingMessageWarnings,
  sourceFilesOf,
} from "../../src/build/messages";

describe("localeCatalogs", () => {
  it("merges every locale's shared, surface and definition messages, and always has the default", async () => {
    const built = project({
      "messages/de.mjs": `export default { shared: { brand: "Demo" } };`,
      "paywalls/sale/messages/de.mjs": `export default { sale: { title: "Ein Geschenk" } };`,
    });
    expect(
      await localeCatalogs(built.project, built.surface, {
        localization: { defaultLocale: "en", messages: { fr: { sale: { title: "Un cadeau" } } } },
      }),
    ).toEqual({
      defaultLocale: "en",
      messages: {
        en: {},
        de: { shared: { brand: "Demo" }, sale: { title: "Ein Geschenk" } },
        fr: { sale: { title: "Un cadeau" } },
      },
    });
  });

  it("names the catalog it could not read", async () => {
    const built = project({ "paywalls/sale/messages/de.mjs": `export default {};` });
    expect(await localeCatalogs(built.project, built.surface, undefined, unreadable)).toEqual({
      unreadable: path.join(built.surface.dir, "messages/de.mjs"),
    });
  });
});

const dirs: string[] = [];

const uses = (...keys: string[]) => keys.map((key) => ({ key, file: "a.tsx", line: 1 }));

const unreadable = async <T>(): Promise<T | undefined> => undefined;

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const messagesOf = (base: string) => {
  const messagesDir = path.join(base, "messages");
  return fs.existsSync(messagesDir)
    ? fs
        .readdirSync(messagesDir)
        .toSorted()
        .map((file) => ({
          locale: path.basename(file, ".mjs"),
          file: path.join(messagesDir, file),
        }))
    : [];
};

const project = (files: Record<string, string>) => {
  const superwallDir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-messages-"));
  dirs.push(superwallDir);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(superwallDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  const dir = path.join(superwallDir, "paywalls/sale");
  return {
    project: { superwallDir, sharedMessages: messagesOf(superwallDir) },
    surface: { kind: "paywall" as const, id: "sale", dir, messages: messagesOf(dir) },
  };
};

describe("dottedKeysIn", () => {
  it("finds dotted literal keys with their line, in any quote", () => {
    const source = [
      `const { t } = useTranslation();`,
      `<h1>{t("sale.title")}</h1>`,
      `<p>{t('sale.body', { days: 3 })}</p>`,
      "<b>{t(`sale.cta`)}</b>",
      `<i>{t( "sale.nested-key.deep" )}</i>`,
    ].join("\n");
    expect(dottedKeysIn(source)).toEqual([
      { key: "sale.title", line: 2 },
      { key: "sale.body", line: 3 },
      { key: "sale.cta", line: 4 },
      { key: "sale.nested-key.deep", line: 5 },
    ]);
  });

  it("skips literal copy, undotted keys, built keys and other functions", () => {
    const source = [
      `t("Literal copy. With a stop.")`,
      `t("title")`,
      `t(\`sale.\${name}\`)`,
      `t("sale." + name)`,
      `t(key)`,
      `format("sale.title")`,
      `alert("sale.title")`,
    ].join("\n");
    expect(dottedKeysIn(source)).toEqual([]);
  });

  it("skips calls on comment lines and segments that start with a digit", () => {
    const source = [
      `// t("old.key")`,
      ` * t("doc.key")`,
      `/* t("block.key") */`,
      `t("v1.2")`,
      `t("app.2fa")`,
      `t("kept.key")`,
    ].join("\n");
    expect(dottedKeysIn(source)).toEqual([{ key: "kept.key", line: 6 }]);
  });
});

describe("sourceFilesOf", () => {
  it("lists script sources, skipping messages and node_modules", () => {
    const { surface } = project({
      "paywalls/sale/app/index.tsx": "",
      "paywalls/sale/app/parts/b.ts": "",
      "paywalls/sale/app/style.css": "",
      "paywalls/sale/config.ts": "",
      "paywalls/sale/messages/en.mjs": "export default {};",
      "paywalls/sale/node_modules/x/index.js": "",
    });
    expect(sourceFilesOf(surface.dir).map((file) => path.relative(surface.dir, file))).toEqual([
      "app/index.tsx",
      "app/parts/b.ts",
      "config.ts",
    ]);
  });
});

describe("missingMessageKeys", () => {
  it("finds flat, nested and mixed keys, and reports each missing key once", () => {
    const catalog = {
      "sale.title": "A little gift",
      sale: { cta: "Claim", "offer.label": "40% off" },
    };
    expect(
      missingMessageKeys(
        uses("sale.title", "sale.cta", "sale.offer.label", "sale.gone", "sale.gone", "sale"),
        catalog,
      ).map((use) => use.key),
    ).toEqual(["sale.gone", "sale"]);
  });
});

describe("missingMessageWarnings", () => {
  it("warns for a key the default locale lacks, naming where it is used", async () => {
    const built = project({
      "messages/en.mjs": `export default { shared: { brand: "Demo" } };`,
      "paywalls/sale/messages/en.mjs": `export default { "sale.title": "A little gift" };`,
      "paywalls/sale/messages/de.mjs": `export default { sale: { cta: "Holen" } };`,
      "paywalls/sale/app/index.tsx": [
        `<h1>{t("sale.title")}</h1>`,
        `<span>{t("shared.brand")}</span>`,
        `<button>{t("sale.cta")}</button>`,
        `<em>{t("Literal copy")}</em>`,
      ].join("\n"),
    });
    expect(await missingMessageWarnings(built.project, built.surface, undefined)).toEqual([
      `paywalls/sale: t("sale.cta") in paywalls/sale/app/index.tsx:3 has no message in the default locale (en), so it renders as "sale.cta"`,
    ]);
  });

  it("reads the definition's messages and default locale", async () => {
    const built = project({
      "paywalls/sale/messages/de.mjs": `export default { "sale.title": "Ein Geschenk" };`,
      "paywalls/sale/app/index.tsx": `t("sale.title"); t("sale.cta");`,
    });
    const definition = {
      localization: { defaultLocale: "de", messages: { de: { sale: { cta: "Holen" } } } },
    };
    expect(await missingMessageWarnings(built.project, built.surface, definition)).toEqual([]);
    expect(
      await missingMessageWarnings(built.project, built.surface, {
        localization: { defaultLocale: "de" },
      }),
    ).toEqual([
      `paywalls/sale: t("sale.cta") in paywalls/sale/app/index.tsx:1 has no message in the default locale (de), so it renders as "sale.cta"`,
    ]);
  });

  it("says nothing when no source calls t with a dotted key", async () => {
    const built = project({ "paywalls/sale/app/index.tsx": `t("Literal copy")` });
    expect(await missingMessageWarnings(built.project, built.surface, undefined)).toEqual([]);
  });

  it("says it could not check when a catalog could not be read, rather than calling every key missing", async () => {
    const built = project({
      "paywalls/sale/messages/en.mjs": `export default { "sale.title": "A little gift" };`,
      "paywalls/sale/app/index.tsx": `t("sale.title")`,
    });
    expect(
      await missingMessageWarnings(built.project, built.surface, undefined, unreadable),
    ).toEqual([
      `paywalls/sale: could not load paywalls/sale/messages/en.mjs to check its t() keys, so missing messages are not reported`,
    ]);
  });

  it("collects uses from every source of the surface", () => {
    const built = project({
      "paywalls/sale/app/index.tsx": `t("a.b")`,
      "paywalls/sale/app/parts/x.ts": `\n t("c.d")`,
    });
    expect(
      messageKeyUses(built.surface).map(({ key, line, file }) => [
        key,
        line,
        path.relative(built.surface.dir, file),
      ]),
    ).toEqual([
      ["a.b", 1, "app/index.tsx"],
      ["c.d", 2, "app/parts/x.ts"],
    ]);
  });
});

describe("defaultLocaleCatalog", () => {
  it("merges shared, surface and definition messages of the default locale only", async () => {
    const built = project({
      "messages/de.mjs": `export default { shared: { brand: "Demo" } };`,
      "paywalls/sale/messages/de.mjs": `export default { sale: { title: "Ein Geschenk" } };`,
      "paywalls/sale/messages/en.mjs": `export default { sale: { title: "A gift" } };`,
    });
    expect(
      await defaultLocaleCatalog(built.project, built.surface, {
        localization: {
          defaultLocale: "de",
          messages: { de: { sale: { cta: "Holen" } }, fr: { sale: { cta: "Obtenir" } } },
        },
      }),
    ).toEqual({
      defaultLocale: "de",
      catalog: { shared: { brand: "Demo" }, sale: { title: "Ein Geschenk", cta: "Holen" } },
    });
  });

  it("names the catalog it could not read", async () => {
    const built = project({ "paywalls/sale/messages/en.mjs": `export default {};` });
    expect(await defaultLocaleCatalog(built.project, built.surface, undefined, unreadable)).toEqual(
      { unreadable: path.join(built.surface.dir, "messages/en.mjs") },
    );
  });
});
