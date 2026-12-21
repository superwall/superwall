import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type sharp from "sharp";
import type { Alias, Plugin, ResolvedConfig } from "vite";

export const IMAGE_LIMIT = 150 * 1024;
export const VIDEO_LIMIT = 1024 * 1024;
export const IMAGE_MAX_EDGE = 2880;
export const VIDEO_MAX_EDGE = 1920;
export const MIN_SAVING = 0.1;
export const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const IMAGE_TYPES = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif"]);
const VIDEO_TYPES = new Set([".mp4", ".mov", ".m4v", ".webm"]);

const ENCODER_SETTINGS = {
  image: `image:v2:${IMAGE_MAX_EDGE}:lanczos3:jpeg85-444:png-lossless:webp85-smart:avif65-444`,
  video: `video:v2:${VIDEO_MAX_EDGE}:lanczos:x264-crf20-aac160:vp9-crf28-opus128`,
};

export type Sharp = typeof sharp;

export type OptimizedAsset = {
  source: string;
  optimized: string;
  before: number;
  after: number;
};

export type MediaReport = {
  optimized: OptimizedAsset[];
  warnings: string[];
};

export type MediaOptions = {
  root: string;
  cacheDir: string;
  ffmpeg?: string;
  loadSharp?: () => Promise<Sharp>;
  now?: () => number;
};

export type MediaPlugin = Plugin & {
  report: () => MediaReport;
  sourcesOf: (file: string) => string[];
};

type AliasResolver = (
  this: { resolve: Resolve },
  id: string,
  importer: string | undefined,
  options: Record<string, unknown>,
) => Promise<ResolvedId | string | null>;

type ResolvedId = { id: string; external?: boolean | "absolute" | "relative" };

type Resolve = (
  id: string,
  importer: string | undefined,
  options: Record<string, unknown>,
) => Promise<ResolvedId | null>;

const aliasMatches = (find: Alias["find"], id: string): boolean =>
  typeof find === "string" ? id === find || id.startsWith(`${find}/`) : find.test(id);

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const importSharp = async (): Promise<Sharp> => (await import("sharp")).default;

const loadEncoder = async (load: () => Promise<Sharp>): Promise<Sharp> => {
  try {
    return await load();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") {
      throw new Error("sharp isn't installed", { cause: error });
    }
    throw new Error(firstLine(String((error as Error).message)), { cause: error });
  }
};

const firstLine = (text: string): string => text.trim().replace(/\n[\s\S]*$/, "");

const lastLine = (text: string): string => text.trim().replace(/^[\s\S]*\n/, "");

const encodeImage = (encoder: Sharp, input: Buffer, extension: string): Promise<Buffer> => {
  const image = encoder(input, { animated: extension === ".webp", autoOrient: true }).resize({
    width: IMAGE_MAX_EDGE,
    height: IMAGE_MAX_EDGE,
    fit: "inside",
    withoutEnlargement: true,
  });
  if (extension === ".png") {
    return image.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  }
  if (extension === ".webp") return image.webp({ quality: 85, smartSubsample: true }).toBuffer();
  if (extension === ".avif") {
    return image.avif({ quality: 65, chromaSubsampling: "4:4:4" }).toBuffer();
  }
  return image.jpeg({ quality: 85, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer();
};

export const videoArguments = (input: string, output: string, extension: string): string[] => {
  const scale =
    `scale='min(iw,${VIDEO_MAX_EDGE})':'min(ih,${VIDEO_MAX_EDGE})'` +
    ":force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos";
  const codecs =
    extension === ".webm"
      ? [
          "-c:v",
          "libvpx-vp9",
          "-crf",
          "28",
          "-b:v",
          "0",
          "-row-mt",
          "1",
          "-c:a",
          "libopus",
          "-b:a",
          "128k",
        ]
      : [
          "-c:v",
          "libx264",
          "-preset",
          "slow",
          "-crf",
          "20",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
        ].concat(["-b:a", "160k", "-movflags", "+faststart"]);
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0?",
    "-vf",
    scale,
    ...codecs,
    output,
  ];
};

const run = (command: string, args: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(new Error(error.code === "ENOENT" ? "ffmpeg isn't installed" : error.message));
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(lastLine(stderr) || `ffmpeg exited with code ${code}`));
    });
  });

const temporary = (target: string): string =>
  `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp${path.extname(target)}`;

const encodeVideo = async (
  ffmpeg: string,
  input: string,
  target: string,
  extension: string,
): Promise<Buffer> => {
  const output = temporary(target);
  try {
    await run(ffmpeg, videoArguments(input, output, extension));
    return fs.readFileSync(output);
  } finally {
    fs.rmSync(output, { force: true });
  }
};

export const writeAtomic = (target: string, data: Buffer): void => {
  const pending = temporary(target);
  fs.writeFileSync(pending, data);
  fs.renameSync(pending, target);
};

const pruneCache = (cacheDir: string, cutoff: number): void => {
  if (!fs.existsSync(cacheDir)) return;
  for (const name of fs.readdirSync(cacheDir)) {
    const file = path.join(cacheDir, name);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.mtimeMs < cutoff) fs.rmSync(file, { force: true });
  }
};

const touch = (file: string, at: number): void => {
  const time = new Date(at);
  fs.utimesSync(file, time, time);
};

const mediaKind = (extension: string): "image" | "video" | undefined => {
  if (IMAGE_TYPES.has(extension)) return "image";
  if (VIDEO_TYPES.has(extension)) return "video";
  return undefined;
};

export const MEDIA_IMPORT = /^[^?]+\.(?:jpe?g|png|webp|avif|gif|mp4|mov|m4v|webm)(?:\?url)?$/i;

const splitQuery = (id: string): [string, string] => {
  const at = id.indexOf("?");
  return at === -1 ? [id, ""] : [id.slice(0, at), id.slice(at)];
};

export const optimizeMedia = (options: MediaOptions): MediaPlugin => {
  const ffmpeg = options.ffmpeg ?? "ffmpeg";
  const loadSharp = options.loadSharp ?? importSharp;
  const jobs = new Map<string, Promise<string | undefined>>();
  const optimized: OptimizedAsset[] = [];
  const warnings: string[] = [];
  const label = (file: string): string =>
    path.relative(options.root, file).split(path.sep).join("/");
  const now = options.now ?? Date.now;
  let pruned = false;

  const optimizeFile = async (file: string): Promise<string | undefined> => {
    const before = fs.statSync(file, { throwIfNoEntry: false })?.size;
    if (before === undefined) return undefined;
    const extension = path.extname(file).toLowerCase();
    const kind = mediaKind(extension);
    if (kind === undefined) {
      if (before > IMAGE_LIMIT) {
        warnings.push(
          `${label(file)} is ${formatBytes(before)}; GIFs aren't optimized, so convert it to MP4 or WebP to ship it smaller.`,
        );
      }
      return undefined;
    }
    if (before <= (kind === "image" ? IMAGE_LIMIT : VIDEO_LIMIT)) return undefined;

    const bytes = fs.readFileSync(file);
    const key = createHash("sha256").update(ENCODER_SETTINGS[kind]).update(bytes).digest("hex");
    const target = path.join(options.cacheDir, `${key}${extension}`);
    const keep = path.join(options.cacheDir, `${key}.keep`);
    if (!pruned) {
      pruned = true;
      pruneCache(options.cacheDir, now() - CACHE_TTL_MS);
    }
    if (fs.existsSync(keep)) {
      touch(keep, now());
      return undefined;
    }

    if (fs.existsSync(target)) touch(target, now());
    else {
      fs.mkdirSync(options.cacheDir, { recursive: true });
      let encoded: Buffer;
      try {
        encoded =
          kind === "image"
            ? await encodeImage(await loadEncoder(loadSharp), bytes, extension)
            : await encodeVideo(ffmpeg, file, target, extension);
      } catch (error) {
        warnings.push(
          `Couldn't optimize ${label(file)}: ${(error as Error).message}. The original ships.`,
        );
        return undefined;
      }
      if (encoded.length > before * (1 - MIN_SAVING)) {
        fs.writeFileSync(keep, "");
        return undefined;
      }
      writeAtomic(target, encoded);
    }

    optimized.push({ source: file, optimized: target, before, after: fs.statSync(target).size });
    return target;
  };

  let aliases: Alias[] = [];

  const resolver: AliasResolver = async function (id, importer, resolveOptions) {
    const alias = aliases.find((entry) => aliasMatches(entry.find, id));
    const rewritten = alias === undefined ? id : id.replace(alias.find, alias.replacement);
    const resolved = await this.resolve(rewritten, importer, { ...resolveOptions, skipSelf: true });
    if (resolved === null || resolved.external) return resolved;
    const [file, query] = splitQuery(resolved.id);
    if (!path.relative(options.cacheDir, file).startsWith("..")) return resolved;
    let job = jobs.get(file);
    if (job === undefined) {
      job = optimizeFile(file);
      jobs.set(file, job);
    }
    const target = await job;
    return target === undefined ? resolved : `${target}${query}`;
  };

  return {
    name: "superwall:optimize-media",
    enforce: "pre",
    config: () => ({
      resolve: { alias: [{ find: MEDIA_IMPORT, replacement: "$&", customResolver: resolver }] },
    }),
    configResolved(config: ResolvedConfig) {
      aliases = config.resolve.alias.filter((entry) => entry.customResolver !== resolver);
    },
    sourcesOf: (file) => [
      ...new Set(
        optimized.filter((asset) => asset.optimized === file).map((asset) => asset.source),
      ),
    ],
    report: () => ({
      optimized: optimized.toSorted((a, b) => a.source.localeCompare(b.source)),
      warnings: warnings.toSorted(),
    }),
  };
};
