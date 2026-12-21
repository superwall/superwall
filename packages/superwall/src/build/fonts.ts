import fs from "node:fs";
import path from "node:path";
import postcss from "postcss";
import parseValue from "postcss-value-parser";
import type { Plugin } from "vite";
import { sha256, type CollectedAssets, type SnapshotAsset } from "./assets";
import { MIN_SAVING, writeAtomic, type MediaReport } from "./optimize";

// At this point Vite has resolved @imports, aliases and relative URLs. Only
// convert the actual local sources of @font-face, never raw or JS imports.
export function hostedFonts(
  base: string,
  cache: string,
  assets: () => CollectedAssets,
  report: MediaReport,
): Plugin {
  return {
    name: "superwall:hosted-fonts",
    enforce: "post",
    async generateBundle(_, bundle) {
      const { routes, assets: files } = assets();
      const originals = new Map(
        files
          .filter((a) => a.mime === "font/ttf" || a.mime === "font/otf")
          .map((a) => [`${base}/${a.fileName}`, a]),
      );
      if (!originals.size) return;
      const copies = new Map<string, string>();
      for (const entry of Object.values(bundle)) {
        if (entry.type !== "asset" || !entry.fileName.endsWith(".css")) continue;
        const css = postcss.parse(String(entry.source));
        const declarations: {
          decl: postcss.Declaration;
          source: SnapshotAsset;
          url: string;
          start: number;
        }[] = [];
        css.walkAtRules(/^font-face$/i, (face) => {
          face.walkDecls(/^src$/i, (decl) => {
            const urls = parseValue(decl.value).nodes.filter(
              (n) => n.type === "function" && n.value.toLowerCase() === "url",
            );
            // Leave author-provided alternatives, tech() requirements, local
            // installations and non-project sources in exactly their order.
            const first = urls[0];
            if (urls.length !== 1 || first.type !== "function" || /\btech\s*\(/i.test(decl.value))
              return;
            const url = first.nodes[0]?.value;
            const source = originals.get(url);
            if (source) declarations.push({ decl, source, url, start: first.sourceIndex });
          });
        });
        for (const { decl, source, url, start } of declarations) {
          let copy = copies.get(url);
          if (copy === undefined) {
            const result = await fontCopy(source, cache, report);
            if (!result) continue;
            this.emitFile({
              type: "asset",
              fileName: result.fileName,
              source: fs.readFileSync(result.path),
            });
            files.push(result);
            copy = `${base}/${result.fileName}`;
            copies.set(url, copy);
          }
          decl.value =
            decl.value.slice(0, start) +
            `url("${copy}") format("woff2"),` +
            decl.value.slice(start);
        }
        if (declarations.length) entry.source = css.toString();
      }
      // The fallback remains uploaded, but must never compete for bandwidth.
      for (const route of Object.values(routes)) {
        for (const asset of route) asset.url = copies.get(asset.url) ?? asset.url;
      }
    },
  };
}

export async function fontCopy(
  source: SnapshotAsset,
  cache: string,
  report: MediaReport,
): Promise<SnapshotAsset | undefined> {
  if (source.bytes > 16 * 1024 * 1024) return;
  const target = path.join(cache, `woff2-v1-${source.sha256}.woff2`);
  try {
    let bytes: Buffer;
    if (fs.existsSync(target)) {
      bytes = fs.readFileSync(target);
      if (bytes.toString("ascii", 0, 4) !== "wOF2" || bytes.readUInt32BE(8) !== bytes.length) {
        fs.rmSync(target);
        return;
      }
      const now = new Date();
      fs.utimesSync(target, now, now);
    } else {
      const data = fs.readFileSync(source.path);
      const signature = data.readUInt32BE();
      if (signature !== 0x00010000 && signature !== 0x4f54544f) return;
      const { compress } = await import("woff2-encoder");
      bytes = Buffer.from(await compress(data));
      if (bytes.length > source.bytes * (1 - MIN_SAVING)) return;
      fs.mkdirSync(cache, { recursive: true });
      writeAtomic(target, bytes);
    }
    const hash = sha256(bytes);
    report.optimized.push({
      source: source.path,
      optimized: target,
      before: source.bytes,
      after: bytes.length,
    });
    return {
      path: target,
      source: source.path,
      sha256: hash,
      fileName: hash + ".woff2",
      bytes: bytes.length,
      mime: "font/woff2",
    };
  } catch {
    report.warnings.push(
      `Couldn't compress ${path.basename(source.path)}. The original font ships.`,
    );
    return;
  }
}
