import { TYPES_FILE } from "@/core/paywalls/project/types";
import {
  formatLock,
  NewerLockError,
  originKey,
  parseLock,
  type LockFile,
  type SurfaceBindings,
  type SurfaceKind,
} from "@/core/paywalls/project/lock";
import type { SourceFile } from "./source";

export interface SurfaceScope {
  kind: SurfaceKind;
  id: string;
}

export interface ArtifactScope {
  kind: "artifact";
  id: string;
}

export interface ProjectScope {
  kind: "project";
}

export type SourceScope = SurfaceScope | ArtifactScope | ProjectScope;

export type PathClass = "own" | "other" | "shared" | "derived";

export const LOCK_FILE = "superwall.lock";

export const ARTIFACT_FILE = "superwall.artifact.json";

export const DERIVED_FILES: ReadonlySet<string> = new Set([LOCK_FILE, TYPES_FILE]);

export const ARTIFACT_DERIVED_FILES: ReadonlySet<string> = new Set([ARTIFACT_FILE]);

export const derivedFilesOf = (scope: SourceScope): ReadonlySet<string> =>
  scope.kind === "artifact" ? ARTIFACT_DERIVED_FILES : DERIVED_FILES;

const SURFACE_DIRS: Readonly<Record<string, SurfaceKind>> = {
  paywalls: "paywall",
  funnels: "funnel",
};

export const surfaceKindOf = (top: string): SurfaceKind | undefined => SURFACE_DIRS[top];

export const surfaceDirOf = (surface: SurfaceScope): string => `${surface.kind}s/${surface.id}`;

export function surfaceOf(relative: string): SurfaceScope | undefined {
  const [top, id, ...rest] = relative.split("/");
  const kind = top === undefined ? undefined : SURFACE_DIRS[top];
  if (!kind || !id || rest.length === 0) return undefined;
  return { kind, id };
}

export function classifyPath(relative: string, scope: SourceScope): PathClass {
  if (derivedFilesOf(scope).has(relative)) return "derived";
  if (scope.kind === "artifact") return "own";
  const surface = surfaceOf(relative);
  if (!surface) return "shared";
  if (scope.kind === "project") return "other";
  return surface.kind === scope.kind && surface.id === scope.id ? "own" : "other";
}

export const isSurfaceRoot = (top: string, scope?: SourceScope): boolean =>
  scope?.kind !== "artifact" && SURFACE_DIRS[top] !== undefined;

export const isOtherSurfaceDir = (top: string, child: string, scope: SourceScope): boolean => {
  if (scope.kind === "artifact") return false;
  const kind = SURFACE_DIRS[top];
  if (kind === undefined) return false;
  return scope.kind === "project" || !(kind === scope.kind && child === scope.id);
};

export class SourceLockUnreadableError extends Error {
  constructor(reason: string) {
    super(
      `The source repo's superwall.lock can't be read (${reason}), so its bindings for other paywalls can't be kept. ` +
        "Rerun with --overwrite-source to replace it with yours.",
    );
  }
}

type Readable = { lock: LockFile } | { reason: string };

const readable = (text: string): Readable => {
  try {
    return { lock: parseLock(text, LOCK_FILE) };
  } catch (error) {
    if (error instanceof NewerLockError) throw error;
    return { reason: error instanceof Error ? error.message : String(error) };
  }
};

export function mergeLockText(
  theirs: string | undefined,
  mine: string,
  scope: SurfaceScope | ProjectScope,
  options: {
    replaceUnreadable?: boolean;
    base?: string;
    application?: string;
    added?: readonly SurfaceScope[];
    removed?: readonly SurfaceScope[];
  } = {},
): string {
  const own = readable(mine);
  if (!("lock" in own)) return mine;
  if (theirs === undefined) return formatLock(scoped(own.lock, scope));
  const read = readable(theirs);
  if (!("lock" in read)) {
    if (!options.replaceUnreadable) throw new SourceLockUnreadableError(read.reason);
    return formatLock(scoped(own.lock, scope));
  }
  const base = options.base === undefined ? undefined : readable(options.base);
  return mergeLocks(
    read.lock,
    own.lock,
    scope,
    base && "lock" in base ? base.lock : undefined,
    options.application,
    options.added,
    options.removed,
  );
}

export function listRemovedSurfaces(
  synced: readonly SurfaceScope[],
  files: readonly SourceFile[],
  scope: SourceScope,
  baseLock: string | undefined,
): SurfaceScope[] {
  const local = readLocal(files, scope);
  if (!local) return [];
  const removed = synced.filter(
    (surface) =>
      !isScope(surface, scope) &&
      !local.present.has(surfaceDirOf(surface)) &&
      !local.bound(surface),
  );
  if (scope.kind !== "paywall" && scope.kind !== "funnel") return removed;
  const base = baseLock === undefined ? undefined : readable(baseLock);
  if (!base || !("lock" in base)) return [];
  const atSync = base.lock;
  const elsewhere = new Set(
    [...local.present.values()]
      .filter((surface) => !isScope(surface, scope))
      .flatMap((surface) =>
        Object.values(local.entryOf(surface) ?? {}).map((binding) => binding.paywallId),
      ),
  );
  return removed.filter((surface) => {
    const section = surface.kind === "paywall" ? atSync.paywalls : atSync.funnels;
    const entry = Object.hasOwn(section, surface.id) ? section[surface.id] : undefined;
    return !Object.values(entry ?? {}).some((binding) => elsewhere.has(binding.paywallId));
  });
}

export function listReboundSurfaces(
  removed: readonly SurfaceScope[],
  theirs: string | undefined,
  base: string | undefined,
): SurfaceScope[] {
  const upstream = theirs === undefined ? undefined : readable(theirs);
  if (!upstream || !("lock" in upstream)) return [];
  const synced = base === undefined ? undefined : readable(base);
  const atSync = synced && "lock" in synced ? synced.lock : undefined;
  const entryOf = (lock: LockFile, surface: SurfaceScope) => {
    const section = surface.kind === "paywall" ? lock.paywalls : lock.funnels;
    return Object.hasOwn(section, surface.id) ? section[surface.id] : undefined;
  };
  const reboundIn = (
    now: Record<string, SurfaceBindings>,
    then: Record<string, SurfaceBindings> | undefined,
    surface: SurfaceScope,
  ): boolean => {
    const entry = Object.hasOwn(now, surface.id) ? now[surface.id] : undefined;
    if (entry === undefined) return false;
    const synced =
      then !== undefined && Object.hasOwn(then, surface.id) ? then[surface.id] : undefined;
    return synced === undefined || !sameBindings(entry, synced);
  };
  return removed.filter((surface) => {
    const now = entryOf(upstream.lock, surface);
    const then = atSync === undefined ? undefined : entryOf(atSync, surface);
    if (now !== undefined && (then === undefined || !sameBindings(now, then))) return true;
    return Object.entries(upstream.lock.sandboxes ?? {}).some(([name, sandbox]) => {
      const before =
        atSync?.sandboxes !== undefined &&
        Object.hasOwn(atSync.sandboxes, name) &&
        atSync.sandboxes[name]?.id === sandbox.id
          ? atSync.sandboxes[name]
          : undefined;
      const kind = surface.kind === "paywall" ? "paywalls" : "funnels";
      return reboundIn(sandbox[kind], before?.[kind], surface);
    });
  });
}

export function listAddedSurfaces(
  synced: readonly SurfaceScope[],
  files: readonly SourceFile[],
  scope: SourceScope,
  application: string | undefined,
): SurfaceScope[] {
  if (scope.kind !== "project" || application === undefined) return [];
  const local = readLocal(files, scope);
  if (!local) return [];
  const inTree = new Set(synced.map(surfaceDirOf));
  return [...local.present.values()].filter(
    (surface) => !inTree.has(surfaceDirOf(surface)) && local.boundTo(surface, application),
  );
}

const isScope = (surface: SurfaceScope, scope: SourceScope): boolean =>
  scope.kind === surface.kind && scope.id === surface.id;

function readLocal(
  files: readonly SourceFile[],
  scope: SourceScope,
):
  | {
      present: Map<string, SurfaceScope>;
      entryOf: (surface: SurfaceScope) => SurfaceBindings | undefined;
      bound: (surface: SurfaceScope) => boolean;
      boundTo: (surface: SurfaceScope, application: string) => boolean;
    }
  | undefined {
  if (scope.kind === "artifact") return undefined;
  const lockFile = files.find((file) => file.path === LOCK_FILE);
  if (!lockFile) return undefined;
  const read = readable(lockFile.content.toString("utf8"));
  if (!("lock" in read)) return undefined;
  const { lock } = read;
  const present = new Map<string, SurfaceScope>();
  for (const file of files) {
    const surface = surfaceOf(file.path);
    if (surface) present.set(surfaceDirOf(surface), surface);
  }
  const entryOf = (surface: SurfaceScope) => {
    const section = surface.kind === "paywall" ? lock.paywalls : lock.funnels;
    return Object.hasOwn(section, surface.id) ? section[surface.id] : undefined;
  };
  return {
    present,
    entryOf,
    bound: (surface) => entryOf(surface) !== undefined,
    boundTo: (surface, application) =>
      Object.keys(entryOf(surface) ?? {}).some((platform) => lock.apps[platform] === application),
  };
}

const SECTIONS = ["paywalls", "funnels"] as const;

const sameBindings = (a: SurfaceBindings, b: SurfaceBindings): boolean => {
  const platforms = Object.keys(a);
  return (
    platforms.length === Object.keys(b).length &&
    platforms.every(
      (platform) =>
        a[platform]?.paywallId === b[platform]?.paywallId &&
        a[platform]?.snapshot === b[platform]?.snapshot &&
        a[platform]?.sourcePending === b[platform]?.sourcePending,
    )
  );
};

function dropRemoved(merged: LockFile, own: LockFile, base: LockFile, application: string): void {
  const pulled = (platform: string) =>
    own.apps[platform] === application && base.apps[platform] === application;
  for (const key of SECTIONS) {
    const bound = new Set(
      Object.values(own[key]).flatMap((bindings) =>
        Object.values(bindings).map((binding) => binding.paywallId),
      ),
    );
    for (const [id, synced] of Object.entries(base[key])) {
      const theirs = merged[key][id];
      if (id in own[key] || theirs === undefined || !sameBindings(theirs, synced)) continue;
      if (!Object.keys(synced).every(pulled)) continue;
      if (Object.values(synced).some((binding) => bound.has(binding.paywallId))) continue;
      delete merged[key][id];
    }
  }
}

function dropFormerNames(
  section: Record<string, SurfaceBindings>,
  surfaceId: string,
  entry: SurfaceBindings,
): void {
  for (const [id, bindings] of Object.entries(section)) {
    if (id === surfaceId) continue;
    const kept = Object.entries(bindings).filter(
      ([platform, binding]) => entry[platform]?.paywallId !== binding.paywallId,
    );
    if (kept.length === Object.keys(bindings).length) continue;
    if (kept.length > 0) section[id] = Object.fromEntries(kept);
    else delete section[id];
  }
}

function mergeLocks(
  other: LockFile,
  own: LockFile,
  scope: SurfaceScope | ProjectScope,
  base?: LockFile,
  application?: string,
  added: readonly SurfaceScope[] = [],
  removed: readonly SurfaceScope[] = [],
): string {
  const section = (lock: LockFile, kind: SurfaceKind) =>
    kind === "paywall" ? lock.paywalls : lock.funnels;
  const conflicting = new Set(
    Object.entries(own.apps)
      .filter(
        ([platform, app]) => other.apps[platform] !== undefined && other.apps[platform] !== app,
      )
      .map(([platform]) => platform),
  );
  const ownApps = Object.fromEntries(
    Object.entries(own.apps).filter(([platform]) => !conflicting.has(platform)),
  );
  const merged: LockFile = {
    version: 1,
    apps: { ...other.apps, ...ownApps },
    paywalls: { ...other.paywalls },
    funnels: { ...other.funnels },
  };
  if (base && application !== undefined) dropRemoved(merged, own, base, application);
  for (const surface of removed) {
    const target = section(merged, surface.kind);
    const theirs = target[surface.id];
    const synced = base === undefined ? undefined : section(base, surface.kind)[surface.id];
    if (theirs !== undefined && (synced === undefined || sameBindings(theirs, synced))) {
      delete target[surface.id];
    }
  }
  const origins = { ...other.origins };
  const surfaces = scope.kind === "project" ? added : [scope, ...added];
  for (const surface of surfaces) {
    const target = section(merged, surface.kind);
    const theirEntry = section(other, surface.kind)[surface.id] ?? {};
    const mineEntry = section(own, surface.kind)[surface.id] ?? {};
    const entry: SurfaceBindings = Object.fromEntries([
      ...Object.entries(theirEntry).filter(([platform]) => conflicting.has(platform)),
      ...Object.entries(mineEntry).filter(([platform]) => !conflicting.has(platform)),
    ]);
    if (Object.keys(entry).length > 0) target[surface.id] = entry;
    else delete target[surface.id];
    dropFormerNames(target, surface.id, entry);

    const key = originKey(surface.kind, surface.id);
    const mineOrigin = own.origins?.[key];
    if (mineOrigin) origins[key] = mineOrigin;
    else delete origins[key];
  }
  if (Object.keys(origins).length > 0) merged.origins = origins;
  const products = keyed(other.products, own.products, base?.products);
  if (Object.keys(products).length > 0) merged.products = products;
  const campaigns = byPlatform(other.campaigns, own.campaigns, base?.campaigns);
  if (Object.keys(campaigns).length > 0) merged.campaigns = campaigns;
  const sandboxes: NonNullable<LockFile["sandboxes"]> = { ...other.sandboxes };
  const bindingsOf = (
    kind: SurfaceKind,
    theirs: Record<string, SurfaceBindings>,
    mine: Record<string, SurfaceBindings>,
    synced: Record<string, SurfaceBindings> | undefined,
  ) => {
    const out: Record<string, SurfaceBindings> = { ...theirs };
    const set = (id: string, value: SurfaceBindings | undefined) => {
      if (value === undefined) delete out[id];
      else
        Object.defineProperty(out, id, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    };
    for (const surface of removed) {
      if (surface.kind !== kind || !Object.hasOwn(out, surface.id)) continue;
      const then =
        synced !== undefined && Object.hasOwn(synced, surface.id) ? synced[surface.id] : undefined;
      const now = out[surface.id];
      if (then === undefined || (now !== undefined && sameBindings(now, then)))
        delete out[surface.id];
    }
    for (const surface of surfaces) {
      if (surface.kind !== kind) continue;
      const entry = Object.hasOwn(mine, surface.id) ? mine[surface.id] : undefined;
      const prior = Object.hasOwn(theirs, surface.id) ? theirs[surface.id] : {};
      if (entry === undefined) continue;
      const next = keyed(prior, entry, ownValue(synced, surface.id));
      set(surface.id, next);
      dropFormerNames(out, surface.id, next);
    }
    return out;
  };
  for (const [name, mine] of Object.entries(own.sandboxes ?? {})) {
    const theirs = Object.hasOwn(sandboxes, name) ? sandboxes[name] : undefined;
    const synced =
      base?.sandboxes !== undefined && Object.hasOwn(base.sandboxes, name)
        ? base.sandboxes[name]
        : undefined;
    const baseSandbox = synced?.id === mine.id ? synced : undefined;
    if (baseSandbox !== undefined && (theirs === undefined || theirs.id !== mine.id)) continue;
    const value =
      theirs === undefined || theirs.id !== mine.id
        ? mine
        : {
            ...theirs,
            ...mine,
            apps: { ...theirs.apps, ...mine.apps },
            keys: { ...theirs.keys, ...mine.keys },
            paywalls: bindingsOf("paywall", theirs.paywalls, mine.paywalls, baseSandbox?.paywalls),
            funnels: bindingsOf("funnel", theirs.funnels, mine.funnels, baseSandbox?.funnels),
            ...(theirs.products || mine.products
              ? { products: keyed(theirs.products, mine.products, baseSandbox?.products) }
              : {}),
            ...(theirs.campaigns || mine.campaigns
              ? { campaigns: byPlatform(theirs.campaigns, mine.campaigns, baseSandbox?.campaigns) }
              : {}),
          };
    Object.defineProperty(sandboxes, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  if (Object.keys(sandboxes).length > 0) merged.sandboxes = sandboxes;

  return formatLock(merged);
}

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const ownValue = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

function keyed<T>(
  theirs: Record<string, T> | undefined,
  mine: Record<string, T> | undefined,
  synced: Record<string, T> | undefined,
): Record<string, T> {
  const out: Record<string, T> = {};
  const put = (id: string, value: T) =>
    Object.defineProperty(out, id, { value, enumerable: true, writable: true, configurable: true });
  for (const [id, value] of Object.entries(theirs ?? {})) put(id, value);
  for (const [id, value] of Object.entries(mine ?? {})) {
    const then = ownValue(synced, id);
    if (then !== undefined && sameValue(value, then)) continue;
    put(id, value);
  }
  return out;
}

function byPlatform<T>(
  theirs: Record<string, Record<string, T>> | undefined,
  mine: Record<string, Record<string, T>> | undefined,
  synced?: Record<string, Record<string, T>>,
): Record<string, Record<string, T>> {
  const out: Record<string, Record<string, T>> = {};
  const put = (id: string, value: Record<string, T>) =>
    Object.defineProperty(out, id, { value, enumerable: true, writable: true, configurable: true });
  for (const [id, platforms] of Object.entries(theirs ?? {})) put(id, platforms);
  for (const [id, platforms] of Object.entries(mine ?? {})) {
    const merged = keyed(ownValue(out, id), platforms, ownValue(synced, id));
    if (Object.keys(merged).length > 0) put(id, merged);
  }
  return out;
}

const withoutSources = ({ sources: _, ...lock }: LockFile): LockFile => lock;

const scoped = (lock: LockFile, scope: SurfaceScope | ProjectScope): LockFile => {
  const { origins: _, ...rest } = withoutSources(lock);
  return scope.kind === "project" ? { ...rest, paywalls: {}, funnels: {} } : withoutSources(lock);
};
