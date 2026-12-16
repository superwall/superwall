// @vitest-environment node
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import sharp from "sharp";
import { build } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CACHE_TTL_MS,
  IMAGE_LIMIT,
  IMAGE_MAX_EDGE,
  VIDEO_LIMIT,
  VIDEO_MAX_EDGE,
  formatBytes,
  optimizeMedia,
  videoArguments,
  type MediaOptions,
  type MediaPlugin,
} from "../../src/build/optimize";
import { collectAssets, type CollectedAssets } from "../../src/build/assets";

let root: string;
let cacheDir: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "sw-optimize-"));
  cacheDir = path.join(root, ".superwall/media");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const noise = (width: number, height: number, channels: 3 | 4 = 3) =>
  sharp({
    create: {
      width,
      height,
      channels,
      background: { r: 90, g: 140, b: 200, alpha: 1 },
      noise: { type: "gaussian", mean: 128, sigma: 40 },
    },
  });

const smooth = async (width: number, height: number, channels: 3 | 4) =>
  sharp(
    await noise(width / 8, height / 8, channels)
      .png()
      .toBuffer(),
  ).resize(width, height, {
    kernel: "cubic",
  });

const write = (name: string, data: Buffer | string): string => {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
};

const fakeFfmpeg = (body: string): string => {
  const file = write(
    "bin/ffmpeg",
    [
      "#!/usr/bin/env node",
      'const fs = require("node:fs");',
      "const args = process.argv.slice(2);",
      `fs.appendFileSync(${JSON.stringify(path.join(root, "ffmpeg.log"))}, JSON.stringify(args) + "\\n");`,
      "const output = args[args.length - 1];",
      body,
    ].join("\n"),
  );
  fs.chmodSync(file, 0o755);
  return file;
};

const ffmpegCalls = (): string[][] => {
  const log = path.join(root, "ffmpeg.log");
  if (!fs.existsSync(log)) return [];
  return fs
    .readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
};

const plugin = (options: Partial<MediaOptions> = {}): MediaPlugin =>
  optimizeMedia({ root, cacheDir, ...options });

type Resolved = { id: string; external?: boolean } | null;

type AliasEntry = {
  find: RegExp;
  customResolver: (
    this: { resolve: (source: string) => Promise<Resolved> },
    source: string,
    importer: string | undefined,
    options: Record<string, unknown>,
  ) => Promise<unknown>;
};

const aliasOf = (media: MediaPlugin): AliasEntry =>
  (media.config as unknown as () => { resolve: { alias: AliasEntry[] } })().resolve.alias[0]!;

const resolveWith = async (
  media: MediaPlugin,
  source: string,
  resolve: (source: string) => Resolved = (value) => ({
    id: path.resolve(root, value.replace(/^\.\//, "")),
  }),
): Promise<unknown> =>
  aliasOf(media).customResolver.call(
    { resolve: async (value) => resolve(value) },
    source,
    undefined,
    {},
  );

describe("formatBytes", () => {
  it("prints bytes, kilobytes and megabytes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 kB");
    expect(formatBytes(14.2 * 1024 * 1024)).toBe("14.2 MB");
  });
});

describe("image optimization", () => {
  it("scales an oversized JPEG down and re-encodes it in place of the original", async () => {
    const file = write(
      "assets/hero.jpg",
      await (await smooth(3200, 400, 3)).jpeg({ quality: 100 }).toBuffer(),
    );
    const media = plugin();

    const target = (await resolveWith(media, "./assets/hero.jpg")) as string;

    expect(target.startsWith(cacheDir)).toBe(true);
    expect(path.extname(target)).toBe(".jpg");
    const meta = await sharp(target).metadata();
    expect(meta.format).toBe("jpeg");
    expect(Math.max(meta.width, meta.height)).toBe(IMAGE_MAX_EDGE);
    const [entry] = media.report().optimized;
    expect(entry).toEqual({
      source: file,
      optimized: target,
      before: fs.statSync(file).size,
      after: fs.statSync(target).size,
    });
    expect(entry!.after).toBeLessThan(entry!.before);
    expect(media.report().warnings).toEqual([]);
  }, 60_000);

  it.each([
    ["png", (image: sharp.Sharp) => image.png(), 4 as const],
    ["webp", (image: sharp.Sharp) => image.webp({ lossless: true }), 4 as const],
    ["avif", (image: sharp.Sharp) => image.avif({ quality: 90 }), 3 as const],
  ])(
    "keeps the %s format and its channels",
    async (extension, encode, channels) => {
      const source = await encode(await smooth(3200, 400, channels)).toBuffer();
      write(`assets/art.${extension}`, source);
      const media = plugin();

      const target = (await resolveWith(media, `./assets/art.${extension}`)) as string;

      const meta = await sharp(target).metadata();
      expect(meta.format).toBe(extension === "avif" ? "heif" : extension);
      expect(meta.width).toBe(IMAGE_MAX_EDGE);
      expect(meta.channels).toBe(channels);
      expect(fs.statSync(target).size).toBeLessThan(source.length);
    },
    60_000,
  );

  it("ships the original when re-encoding saves under 10%, and remembers that", async () => {
    const source = await noise(900, 900).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
    expect(source.length).toBeGreaterThan(IMAGE_LIMIT);
    const file = write("assets/tight.jpg", source);
    let loads = 0;
    const loadSharp = async () => {
      loads += 1;
      return sharp;
    };

    const first = plugin({ loadSharp });
    expect(await resolveWith(first, "./assets/tight.jpg")).toEqual({ id: file });
    expect(first.report().optimized).toEqual([]);

    const second = plugin({ loadSharp });
    expect(await resolveWith(second, "./assets/tight.jpg")).toEqual({ id: file });
    expect(loads).toBe(1);
  });

  it("leaves images under the limit alone without encoding them", async () => {
    const file = write("assets/icon.png", await noise(64, 64).png().toBuffer());
    let loads = 0;
    const media = plugin({
      loadSharp: async () => {
        loads += 1;
        return sharp;
      },
    });

    expect(await resolveWith(media, "./assets/icon.png")).toEqual({ id: file });
    expect(loads).toBe(0);
    expect(media.report()).toEqual({ optimized: [], warnings: [] });
  });

  it("reuses the cached copy on the next build without encoding again", async () => {
    write("assets/hero.jpg", await noise(2400, 1600).jpeg({ quality: 100 }).toBuffer());
    const first = await resolveWith(plugin(), "./assets/hero.jpg");
    let loads = 0;
    const again = plugin({
      loadSharp: async () => {
        loads += 1;
        return sharp;
      },
    });

    expect(await resolveWith(again, "./assets/hero.jpg")).toBe(first);
    expect(loads).toBe(0);
    expect(again.report().optimized).toHaveLength(1);
  });

  it("drops cache entries no build used for 30 days and refreshes the ones it uses", async () => {
    write("assets/hero.jpg", await noise(2400, 1600).jpeg({ quality: 100 }).toBuffer());
    write(
      "assets/tight.jpg",
      await noise(900, 900).jpeg({ quality: 80, mozjpeg: true }).toBuffer(),
    );
    const hero = await resolveWith(plugin(), "./assets/hero.jpg");
    await resolveWith(plugin(), "./assets/tight.jpg");
    const target = String(hero);
    const [keep] = fs.readdirSync(cacheDir).filter((name) => name.endsWith(".keep"));
    const marker = path.join(cacheDir, String(keep));
    const stale = path.join(cacheDir, "stale.mp4");
    fs.writeFileSync(stale, "old");
    const now = Date.now() + 20 * 24 * 60 * 60 * 1000;
    const old = new Date(now - CACHE_TTL_MS - 1000);
    for (const file of [stale, target, marker]) fs.utimesSync(file, old, old);
    fs.utimesSync(target, new Date(now - 1000), new Date(now - 1000));
    fs.utimesSync(marker, new Date(now - 1000), new Date(now - 1000));

    const media = plugin({ now: () => now });
    expect(await resolveWith(media, "./assets/hero.jpg")).toBe(hero);
    await resolveWith(media, "./assets/tight.jpg");

    expect(fs.existsSync(stale)).toBe(false);
    expect(Math.round(fs.statSync(target).mtimeMs)).toBe(now);
    expect(Math.round(fs.statSync(marker).mtimeMs)).toBe(now);
  });

  it("warns and ships the original when sharp isn't installed", async () => {
    const file = write(
      "assets/hero.jpg",
      await noise(2400, 1600).jpeg({ quality: 100 }).toBuffer(),
    );
    const media = plugin({
      loadSharp: () =>
        Promise.reject(
          Object.assign(new Error("Cannot find package 'sharp'"), { code: "ERR_MODULE_NOT_FOUND" }),
        ),
    });

    expect(await resolveWith(media, "./assets/hero.jpg")).toEqual({ id: file });
    expect(media.report().warnings).toEqual([
      "Couldn't optimize assets/hero.jpg: sharp isn't installed. The original ships.",
    ]);
  });

  it("reports the first line of any other sharp load failure", async () => {
    write("assets/hero.jpg", await noise(2400, 1600).jpeg({ quality: 100 }).toBuffer());
    const commonjs = plugin({
      loadSharp: () =>
        Promise.reject(Object.assign(new Error("gone"), { code: "MODULE_NOT_FOUND" })),
    });
    const broken = plugin({
      loadSharp: () =>
        Promise.reject(
          new Error("Could not load the sharp module using the linux-x64 runtime\nmore"),
        ),
    });

    await resolveWith(commonjs, "./assets/hero.jpg");
    await resolveWith(broken, "./assets/hero.jpg");

    expect(commonjs.report().warnings[0]).toContain(": sharp isn't installed.");
    expect(broken.report().warnings).toEqual([
      "Couldn't optimize assets/hero.jpg: Could not load the sharp module using the linux-x64 runtime. The original ships.",
    ]);
  });

  it("warns that a large GIF isn't optimized and suggests a format that is", async () => {
    const file = write("assets/loop.gif", Buffer.alloc(IMAGE_LIMIT + 1, 7));
    write("assets/tiny.gif", Buffer.alloc(IMAGE_LIMIT, 7));
    const media = plugin();

    expect(await resolveWith(media, "./assets/loop.gif")).toEqual({ id: file });
    await resolveWith(media, "./assets/tiny.gif");

    expect(media.report().warnings).toEqual([
      `assets/loop.gif is ${formatBytes(fs.statSync(file).size)}; GIFs aren't optimized, so convert it to MP4 or WebP to ship it smaller.`,
    ]);
  });
});

describe("video optimization", () => {
  const big = (name: string): string => write(name, Buffer.alloc(VIDEO_LIMIT + 1, 7));

  it("re-encodes an oversized MP4 to H.264/AAC with faststart, capped at 1920 px", async () => {
    const file = big("assets/intro.mp4");
    const ffmpeg = fakeFfmpeg("fs.writeFileSync(output, Buffer.alloc(1000, 1));");
    const media = plugin({ ffmpeg });

    const target = (await resolveWith(media, "./assets/intro.mp4?url")) as string;

    expect(target).toMatch(new RegExp(`^${cacheDir}/[0-9a-f]{64}\\.mp4\\?url$`));
    const [args] = ffmpegCalls();
    expect(args).toEqual(videoArguments(file, args!.at(-1)!, ".mp4"));
    expect(args).toEqual(expect.arrayContaining(["libx264", "aac", "+faststart", "0:a:0?"]));
    expect(args!.join(" ")).toContain(`min(iw,${VIDEO_MAX_EDGE})`);
    expect(media.report().optimized).toEqual([
      { source: file, optimized: target.replace("?url", ""), before: VIDEO_LIMIT + 1, after: 1000 },
    ]);
    expect(fs.readdirSync(cacheDir).filter((name) => name.includes(".tmp"))).toEqual([]);
  });

  it("encodes WebM as VP9 with Opus", () => {
    const args = videoArguments("in.webm", "out.webm", ".webm");
    expect(args).toEqual(expect.arrayContaining(["libvpx-vp9", "libopus"]));
    expect(args).not.toContain("libx264");
  });

  it("encodes each file once, however many modules import it, and caches it across builds", async () => {
    big("assets/intro.mov");
    const ffmpeg = fakeFfmpeg("fs.writeFileSync(output, Buffer.alloc(10, 1));");
    const media = plugin({ ffmpeg });

    const [a, b] = await Promise.all([
      resolveWith(media, "./assets/intro.mov"),
      resolveWith(media, "./assets/intro.mov"),
    ]);
    const again = await resolveWith(plugin({ ffmpeg }), "./assets/intro.mov");

    expect(a).toBe(b);
    expect(again).toBe(a);
    expect(ffmpegCalls()).toHaveLength(1);
    expect(media.report().optimized).toHaveLength(1);
  });

  it("leaves videos under 1 MB alone", async () => {
    const file = write("assets/clip.webm", Buffer.alloc(VIDEO_LIMIT, 1));
    const media = plugin({ ffmpeg: fakeFfmpeg("process.exit(1);") });

    expect(await resolveWith(media, "./assets/clip.webm")).toEqual({ id: file });
    expect(ffmpegCalls()).toEqual([]);
  });

  it("ships the original when the encode isn't 10% smaller", async () => {
    const file = big("assets/intro.m4v");
    const media = plugin({
      ffmpeg: fakeFfmpeg(`fs.writeFileSync(output, Buffer.alloc(${VIDEO_LIMIT}, 1));`),
    });

    expect(await resolveWith(media, "./assets/intro.m4v")).toEqual({ id: file });
    expect(media.report()).toEqual({ optimized: [], warnings: [] });
  });

  it.each([
    ["ffmpeg is missing", () => path.join(root, "nowhere/ffmpeg"), () => "ffmpeg isn't installed"],
    [
      "ffmpeg fails",
      () =>
        fakeFfmpeg('process.stderr.write("noise\\nUnknown encoder libx264\\n"); process.exit(1);'),
      () => "Unknown encoder libx264",
    ],
    [
      "ffmpeg fails silently",
      () => fakeFfmpeg("process.exit(3);"),
      () => "ffmpeg exited with code 3",
    ],
    [
      "ffmpeg can't run",
      () => write("bin/locked", "not a program"),
      (ffmpeg: string) => `spawn ${ffmpeg} EACCES`,
    ],
  ])("warns and ships the original when %s", async (_case, command, reason) => {
    const file = big("assets/intro.mp4");
    const ffmpeg = command();
    const media = plugin({ ffmpeg });

    expect(await resolveWith(media, "./assets/intro.mp4")).toEqual({ id: file });
    expect(media.report().warnings).toEqual([
      `Couldn't optimize assets/intro.mp4: ${reason(ffmpeg)}. The original ships.`,
    ]);
    expect(fs.readdirSync(cacheDir)).toEqual([]);
  });

  const realFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

  it.skipIf(!realFfmpeg)(
    "shrinks a real high-bitrate video with the system ffmpeg",
    async () => {
      const file = path.join(root, "assets/real.mp4");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      spawnSync("ffmpeg", [
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=2560x1440:rate=30:duration=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-c:v",
        "libx264",
        "-b:v",
        "20M",
        "-c:a",
        "aac",
        "-shortest",
        file,
      ]);
      const media = plugin();

      const target = (await resolveWith(media, "./assets/real.mp4")) as string;

      const probe = spawnSync("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,width,height",
        "-of",
        "json",
        target,
      ]);
      const streams = (
        JSON.parse(probe.stdout.toString()) as {
          streams: { codec_type: string; width?: number; height?: number }[];
        }
      ).streams;
      expect(streams.map((stream) => stream.codec_type).toSorted()).toEqual(["audio", "video"]);
      expect(streams.find((stream) => stream.codec_type === "video")).toMatchObject({
        width: 1920,
        height: 1080,
      });
      expect(fs.statSync(target).size).toBeLessThan(fs.statSync(file).size);
    },
    60_000,
  );
});

describe("media alias", () => {
  it("matches media imports, alone or with ?url, and nothing else", () => {
    const { find } = aliasOf(plugin());

    expect(
      ["./a.jpg", "@/assets/b.JPEG", "c.png?url", "/x/d.webp", "e.avif", "f.gif"].every((id) =>
        find.test(id),
      ),
    ).toBe(true);
    expect(["./g.mp4", "h.mov", "i.m4v", "j.webm?url"].every((id) => find.test(id))).toBe(true);
    expect(
      ["./app.tsx", "a.jpg?raw", "a.jpg?inline", "k.svg", "l.mp3", "m.woff2", "n.json"].some((id) =>
        find.test(id),
      ),
    ).toBe(false);
  });

  it("leaves already-optimized copies in the cache alone", async () => {
    fs.mkdirSync(cacheDir, { recursive: true });
    const cached = path.join(cacheDir, "abc.jpg");
    fs.writeFileSync(cached, Buffer.alloc(IMAGE_LIMIT + 1));

    expect(await resolveWith(plugin(), cached, () => ({ id: cached }))).toEqual({ id: cached });
  });

  it("passes through unresolved, external and missing files", async () => {
    const media = plugin();

    expect(await resolveWith(media, "./gone.png", () => null)).toBeNull();
    expect(
      await resolveWith(media, "https://cdn.test/a.png", () => ({
        id: "https://cdn.test/a.png",
        external: true,
      })),
    ).toEqual({ id: "https://cdn.test/a.png", external: true });
    expect(await resolveWith(media, "./gone.png")).toEqual({ id: path.join(root, "gone.png") });
  });

  it("redirects JS, aliased, ?url, CSS url() and @import-ed CSS references to the optimized bytes in a real Vite build", async () => {
    write("assets/hero.jpg", await noise(2400, 1600).jpeg({ quality: 100 }).toBuffer());
    write("assets/icon.png", await noise(32, 32).png().toBuffer());
    write("design/base.css", ".banner { background: url(../assets/hero.jpg); }");
    write(
      "app/theme.css",
      [
        '@import "@/design/base.css";',
        ".hero { background: url(@/assets/hero.jpg); }",
        ".icon { background: url(../assets/icon.png); }",
      ].join("\n"),
    );
    const entry = write(
      "app/main.js",
      [
        'import "./theme.css";',
        'import hero from "../assets/hero.jpg";',
        'import heroUrl from "@/assets/hero.jpg?url";',
        'import heroMedia from "~media/hero.jpg";',
        'import icon from "@/assets/icon.png";',
        'import { lazy } from "@/lib/lazy.js";',
        "export default [hero, heroUrl, heroMedia, icon, lazy];",
      ].join("\n"),
    );
    write("lib/lazy.js", "export const lazy = 1;");
    const media = plugin();

    const output = (await build({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: [media],
      resolve: {
        alias: [
          { find: "@", replacement: root },
          { find: /^~media\//, replacement: `${root}/assets/` },
        ],
      },
      build: {
        write: false,
        assetsInlineLimit: 0,
        rollupOptions: { input: entry },
      },
    })) as {
      output: { type: string; fileName: string; code?: string; source?: string | Uint8Array }[];
    };

    const [optimized] = media.report().optimized;
    const images = output.output.filter((item) => item.fileName.endsWith(".jpg"));
    expect(images).toHaveLength(1);
    expect(Buffer.from(images[0]!.source as Uint8Array)).toEqual(
      fs.readFileSync(optimized!.optimized),
    );
    const css = String(output.output.find((item) => item.fileName.endsWith(".css"))?.source);
    expect(css.match(new RegExp(images[0]!.fileName.replace("assets/", ""), "g"))).toHaveLength(2);
    expect(output.output.filter((item) => item.fileName.endsWith(".png"))).toHaveLength(1);
    expect(media.report().optimized).toHaveLength(1);
  }, 30_000);

  it("names the original, not the cached copy, as an import from outside the project", async () => {
    const project = path.join(fs.realpathSync(root), "project");
    write("outside/hero.jpg", await noise(2400, 1600).jpeg({ quality: 100 }).toBuffer());
    const entry = write("project/app/main.js", 'export { default } from "../../outside/hero.jpg";');
    const media = optimizeMedia({
      root: project,
      cacheDir: path.join(project, ".superwall/media"),
    });
    let collected: CollectedAssets | undefined;

    await build({
      configFile: false,
      root: project,
      logLevel: "silent",
      plugins: [
        media,
        collectAssets(
          project,
          project,
          {
            kind: "paywall",
            id: "x",
            dir: project,
            configFile: "",
            routes: [],
            messages: [],
            diagnostics: [],
          },
          undefined,
          [],
          (value) => {
            collected = value;
          },
          media.sourcesOf,
        ),
      ],
      build: { write: false, assetsInlineLimit: 0, rollupOptions: { input: entry } },
    });

    expect(media.report().optimized).toHaveLength(1);
    expect(collected?.assets[0]?.source).toBe(path.join(fs.realpathSync(root), "outside/hero.jpg"));
    expect(collected?.externalSources).toEqual(["../outside/hero.jpg"]);
  }, 30_000);

  it("keeps every origin of identical files that share one optimized copy", async () => {
    const project = path.join(fs.realpathSync(root), "project");
    const bytes = await noise(2400, 1600).jpeg({ quality: 100 }).toBuffer();
    write("project/assets/hero.jpg", bytes);
    write("project/components/hero.jpg", bytes);
    write("outside/hero.jpg", bytes);
    const entry = write(
      "project/app/main.js",
      [
        'import a from "../assets/hero.jpg";',
        'import b from "../components/hero.jpg";',
        'import c from "../../outside/hero.jpg";',
        "export default [a, b, c];",
      ].join("\n"),
    );
    const media = optimizeMedia({
      root: project,
      cacheDir: path.join(project, ".superwall/media"),
    });
    let collected: CollectedAssets | undefined;

    await build({
      configFile: false,
      root: project,
      logLevel: "silent",
      plugins: [
        media,
        collectAssets(
          project,
          project,
          {
            kind: "paywall",
            id: "x",
            dir: project,
            configFile: "",
            routes: [],
            messages: [],
            diagnostics: [],
          },
          "https://cdn.test/1",
          [],
          (value) => {
            collected = value;
          },
          media.sourcesOf,
        ),
      ],
      build: { write: false, assetsInlineLimit: 0, rollupOptions: { input: entry } },
    });

    expect(collected?.assets).toHaveLength(1);
    expect(media.sourcesOf(collected!.assets[0]!.path)).toHaveLength(3);
    expect(collected?.externalSources).toEqual(["../outside/hero.jpg"]);
    expect(collected?.misplaced).toContain("components/hero.jpg");
    expect(collected?.misplaced).not.toContain("assets/hero.jpg\n");
  }, 30_000);
  it("tags an optimized asset with the locale of the file it came from", async () => {
    const project = path.join(fs.realpathSync(root), "project");
    write("project/assets/de/hero.jpg", await noise(2400, 1600).jpeg({ quality: 100 }).toBuffer());
    const entry = write("project/app/main.js", 'export { default } from "../assets/de/hero.jpg";');
    const media = optimizeMedia({
      root: project,
      cacheDir: path.join(project, ".superwall/media"),
    });
    let collected: CollectedAssets | undefined;

    await build({
      configFile: false,
      root: project,
      logLevel: "silent",
      plugins: [
        media,
        collectAssets(
          project,
          project,
          {
            kind: "paywall",
            id: "x",
            dir: project,
            configFile: "",
            routes: [],
            messages: [],
            diagnostics: [],
          },
          "https://cdn.test/1",
          ["de", "en"],
          (value) => {
            collected = value;
          },
          media.sourcesOf,
        ),
      ],
      build: { write: false, assetsInlineLimit: 0, rollupOptions: { input: entry } },
    });

    expect(media.report().optimized).toHaveLength(1);
    expect(collected?.routes["*"]).toEqual([
      expect.objectContaining({ as: "image", locale: "de" }),
    ]);
  }, 30_000);
});
