import { cpus } from "node:os";
import pc from "picocolors";
import type { SuperwallApi } from "@/core/api/client";
import {
  livePaywall,
  platformStore,
  pushedProducts,
  promotePaywallVersion,
  pushPaywallVersion,
  renamePaywall,
  versionProducts,
  type ProductStores,
} from "@/core/api/resources";
import { assetBaseUrl, requireAssets, syncAssets } from "@/core/paywalls/assets";
import { PLATFORMS, platformFor, resolveApps } from "@/core/paywalls/binding/apps";
import { resolveBinding, type ResolvedBinding } from "@/core/paywalls/binding/binding";
import { parseRenameFlags, resolveRenames } from "@/core/paywalls/binding/renames";
import {
  parsePlatformFlags,
  planTargets,
  surfaceKey,
  targetLabel,
  wantedPlatforms,
  type DeclaredPlatforms,
  type SurfaceTarget,
} from "@/core/paywalls/binding/targets";
import { pickAdoptOption } from "@/core/paywalls/pickers/adopt";
import { pickApplicationOption } from "@/core/paywalls/pickers/application";
import { pickRenameOption } from "@/core/paywalls/pickers/rename";
import { pickStaleOption } from "@/core/paywalls/pickers/stale";
import {
  listProjectCatalogue,
  projectForApplication,
  requireProducts,
  type ProjectCatalogue,
} from "@/core/paywalls/products";
import {
  frameworkVersion,
  resolveFramework,
  type Framework,
  type FrameworkProject,
  type FrameworkSurface,
} from "@/core/paywalls/project/framework";
import {
  describeBindings,
  readLock,
  readTarget,
  writeSnapshot,
  type LockFile,
} from "@/core/paywalls/project/lock";
import { sandboxFor } from "@/core/paywalls/project/branch";
import { pushCampaigns, pushProducts } from "@/core/paywalls/resources/apply";
import { writeProjectScaffold } from "@/core/paywalls/project/scaffold";
import { collectProjectDeclarations, writeProjectTypes } from "@/core/paywalls/project/types";
import { warnNotPortable } from "@/core/paywalls/source/portability";
import { paywallFor } from "@/core/paywalls/pull";
import { collectSourceFiles, type CollectedFiles } from "@/core/paywalls/source/source";
import {
  assertGit,
  checkSource,
  pushProjectSource,
  pushSource,
} from "@/core/paywalls/source/source-push";
import { formatTokenFinding, lintDesignTokens } from "@/core/paywalls/project/design-lint";
import { VERSION } from "@/environment";
import type { CommandContext } from "@/program/command";
import type { OutputMode } from "@/program/output";
import { requireApi } from "@/core/paywalls/project/session";
import { ui } from "@/ui";
import {
  BIND_VERB,
  kb,
  pendingPromoteWarning,
  pushedLine,
  renamedLine,
  resolveNote,
  took,
  transition,
  weight,
} from "./output";
import {
  needsWork,
  parseIds,
  requireClean,
  requireProject,
  resolveProjectDir,
  selectSurfaces,
  skippedDiagnostics,
  storesDiffer,
} from "./selection";

export interface PushContext {
  api: SuperwallApi;
  interactive: boolean;
  outputMode: OutputMode;
}

export interface PushOptions {
  promote: boolean;
  dir?: string;
  ids?: readonly string[];
  platforms?: readonly string[];
  renames?: readonly string[];
  message?: string;
  overwriteSource?: boolean;
  existing?: boolean;
  source?: boolean;
  sandbox?: string;
  load?: (dir: string) => Promise<Framework>;
  branch?: (dir: string) => Promise<string | undefined>;
}

async function pooled<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      const item = items[index];
      if (item === undefined) continue;
      results[index] = await work(item, index);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function timed<T>(work: () => Promise<T>): Promise<{ value: T; took: string }> {
  const at = Date.now();
  const value = await work();
  return { value, took: took(at) };
}

export async function group(
  outputMode: OutputMode,
  id: string,
  work: (note: (message: string) => void) => Promise<string[]>,
): Promise<void> {
  const spin = outputMode === "rich" ? ui.spinner() : undefined;
  spin?.start(id);
  try {
    const lines = await work((message) => spin?.message(`${id}  ${pc.dim(message)}`));
    const block = [pc.bold(id), ...lines].join("\n");
    if (spin) spin.stop(block);
    else ui.info(block);
  } catch (error) {
    if (spin) spin.stop(pc.red(`${id} failed`));
    else ui.info(pc.red(`${id} failed`));
    throw error;
  }
}

interface PushOutcome {
  id: string;
  version: number;
  live: boolean;
}

function summary(
  outcomes: PushOutcome[],
  skipped: number,
  promoted: boolean,
  renamed: number,
  sandbox: string | undefined,
): void {
  const count = outcomes.length;
  const noun = (n: number) => (n === 1 ? "paywall" : "paywalls");
  const idle = skipped - renamed;
  const unchanged =
    (renamed > 0 && count > 0 ? ` · ${renamed} renamed` : "") +
    (idle > 0 ? ` · ${pc.dim(`${idle} unchanged`)}` : "");

  if (count === 0 && renamed > 0) {
    ui.outro(`${renamed} ${noun(renamed)} renamed${unchanged}.`);
    return;
  }
  if (count === 0) {
    ui.outro(skipped > 0 ? `Nothing to do · ${skipped} unchanged.` : "Nothing to do.");
    return;
  }
  if (promoted) {
    const where = sandbox === undefined ? "" : ` in sandbox ${sandbox}`;
    ui.outro(`${pc.green(`${count} ${noun(count)} live${where}`)}${unchanged}.`);
    return;
  }
  ui.outro(
    `${count} ${noun(count)} pushed${unchanged} · run \`superwall promote\` to publish ${count === 1 ? "it" : "them"}.`,
  );
}

interface Prepared {
  target: SurfaceTarget;
  bind: ResolvedBinding;
  build: Awaited<ReturnType<Framework["buildSnapshot"]>>;
  live?: number;
  changed: boolean;
  pending: boolean;
  unsourced?: number;
  stores: ProductStores;
  rename?: Rename;
}

interface Rename {
  from?: string;
  to: string;
}

function nameDrift(wanted: string | undefined, live: string | undefined): Rename | undefined {
  const to = wanted?.trim();
  if (!to || to === live) return undefined;
  return { from: live, to };
}

const BUILD_CONCURRENCY = Math.max(2, Math.min(8, cpus().length - 1));

type UnboundTarget = Pick<SurfaceTarget, "surface" | "platform">;

const isBound = (lock: LockFile, target: UnboundTarget): boolean => {
  const section = target.surface.kind === "paywall" ? lock.paywalls : lock.funnels;
  return section[target.surface.id]?.[target.platform] !== undefined;
};

function boundScope(
  lock: LockFile,
  surfaces: readonly FrameworkSurface[],
  declared: DeclaredPlatforms,
  only: readonly string[],
): {
  surfaces: FrameworkSurface[];
  declared: DeclaredPlatforms;
  apps: Record<string, string>;
  unbound: UnboundTarget[];
} {
  const allowed = only.map((entry) => platformFor(lock.apps, entry) ?? entry);
  const wanted = (platform: string) => only.length === 0 || allowed.includes(platform);
  const apps = Object.fromEntries(
    Object.entries(lock.apps).filter(([platform]) => wanted(platform)),
  );
  const scoped: FrameworkSurface[] = [];
  const narrowed: DeclaredPlatforms = { ...declared };
  const unbound: UnboundTarget[] = [];
  for (const surface of surfaces) {
    const platforms = declared[surfaceKey(surface)];
    if (platforms === undefined) {
      if (Object.keys(lock.apps).length > 1)
        planTargets({ surfaces: [surface], declared, apps: lock.apps });
      if (Object.keys(apps).length > 0) scoped.push(surface);
      continue;
    }
    const kept: string[] = [];
    for (const platform of platforms) {
      if (!wanted(platform)) continue;
      if (isBound(lock, { surface, platform })) kept.push(platform);
      else unbound.push({ surface, platform });
    }
    narrowed[surfaceKey(surface)] = kept;
    if (kept.length > 0) scoped.push(surface);
  }
  return { surfaces: scoped, declared: narrowed, apps, unbound };
}

async function checkBeforeCreate(
  context: PushContext,
  input: {
    project: FrameworkProject;
    lock: LockFile;
    targets: readonly SurfaceTarget[];
    source: CollectedFiles;
    frameworkVersion: string;
    overwriteSource: boolean;
  },
): Promise<void> {
  if (input.targets.length === 0) return;
  if (!input.source.ok) throw new Error(input.source.reason);
  await assertGit();
  if (input.overwriteSource) return;
  const files = input.source.files;
  const through = new Map<string, string | undefined>();
  const checked = new Set<string>();
  for (const target of input.targets) {
    const key = `${target.applicationId}:${surfaceKey(target.surface)}`;
    if (checked.has(key)) continue;
    checked.add(key);
    if (!through.has(target.applicationId)) {
      const platforms = Object.entries(input.lock.apps)
        .filter(([, applicationId]) => applicationId === target.applicationId)
        .map(([platform]) => platform);
      through.set(
        target.applicationId,
        await paywallFor(context.api, input.lock, {
          applicationId: target.applicationId,
          platforms,
        }),
      );
    }
    const paywallId = through.get(target.applicationId);
    if (paywallId === undefined) continue;
    await checkSource({
      api: context.api,
      superwallDir: input.project.superwallDir,
      paywallId,
      applicationId: target.applicationId,
      files,
      framework: input.frameworkVersion,
      surface: target.surface.id,
      kind: target.surface.kind,
    });
  }
}

async function prepare(
  context: PushContext,
  input: {
    framework: Framework;
    project: FrameworkProject;
    surfaces: FrameworkSurface[];
    declared: DeclaredPlatforms;
    platforms: readonly string[];
    existing: boolean;
    source: CollectedFiles;
    frameworkVersion: string;
    overwriteSource: boolean;
    sandbox: string | undefined;
    beforeCatalogue?: () => Promise<void>;
  },
): Promise<{ prepared: Prepared[]; multi: boolean; unbound: UnboundTarget[] }> {
  const { framework, project, sandbox } = input;
  const only = parsePlatformFlags(input.platforms);
  const lock = readTarget(project.superwallDir, sandbox);
  const scope = input.existing
    ? boundScope(lock, input.surfaces, input.declared, only)
    : { surfaces: input.surfaces, declared: input.declared, apps: undefined, unbound: [] };

  const apps =
    scope.apps ??
    (await resolveApps({
      api: context.api,
      superwallDir: project.superwallDir,
      wanted: wantedPlatforms(scope.surfaces, scope.declared).filter(
        (platform) => only.length === 0 || !only.every(isPlatformName) || only.includes(platform),
      ),
      pickApplication: context.interactive ? pickApplicationOption : undefined,
      sandbox,
    }));
  const multi = Object.keys(input.existing ? lock.apps : apps).length > 1;
  const planned =
    scope.surfaces.length === 0
      ? []
      : planTargets({
          surfaces: scope.surfaces,
          declared: scope.declared,
          apps,
          only: input.existing ? [] : only,
        });
  const targets = input.existing ? planned.filter((target) => isBound(lock, target)) : planned;
  const unbound = [...scope.unbound, ...planned.filter((target) => !targets.includes(target))];

  const spin = context.outputMode === "rich" ? ui.spinner() : undefined;
  const label =
    targets.length === 1 && targets[0] !== undefined
      ? targetLabel(targets[0], multi)
      : `${targets.length} paywalls`;
  spin?.start(`Building ${label}`);
  const at = Date.now();
  try {
    await checkBeforeCreate(context, {
      project,
      lock,
      targets: targets.filter((target) => !isBound(lock, target)),
      source: input.source,
      frameworkVersion: input.frameworkVersion,
      overwriteSource: input.overwriteSource,
    });

    await input.beforeCatalogue?.();
    const projectIds = new Map<string, string | undefined>();
    for (const target of targets) {
      if (projectIds.has(target.applicationId)) continue;
      projectIds.set(
        target.applicationId,
        await projectForApplication(context.api, target.applicationId),
      );
    }
    const catalogues = new Map<string, ProjectCatalogue>();
    for (const projectId of new Set(projectIds.values())) {
      if (projectId === undefined) continue;
      catalogues.set(projectId, await listProjectCatalogue(context.api, projectId));
    }
    const catalogueOf = (target: SurfaceTarget): ProjectCatalogue | undefined => {
      const projectId = projectIds.get(target.applicationId);
      return projectId === undefined ? undefined : catalogues.get(projectId);
    };

    const builds = await pooled(targets, BUILD_CONCURRENCY, (target) =>
      framework.buildSnapshot(project, target.surface, {
        assetBaseUrl: assetBaseUrl(target.applicationId),
        platform: target.platform,
        catalogue: catalogueOf(target)?.variables,
        stores: catalogueOf(target)?.stores,
      }),
    );

    for (const [projectId, catalogue] of catalogues) {
      requireProducts(
        catalogue.variables,
        targets.flatMap((target, index) =>
          projectIds.get(target.applicationId) === projectId
            ? [{ id: target.surface.id, products: builds[index]?.products }]
            : [],
        ),
      );
    }

    const bindings: ResolvedBinding[] = [];
    for (const [index, target] of targets.entries()) {
      bindings.push(
        await resolveBinding({
          api: context.api,
          superwallDir: project.superwallDir,
          surface: target.surface,
          app: { platform: target.platform, applicationId: target.applicationId },
          name: builds[index]?.name,
          surfaces: project.surfaces,
          renamesResolved: true,
          confirmAdopt: context.interactive ? pickAdoptOption : undefined,
          sandbox,
        }),
      );
    }

    const prepared = await pooled(targets, BUILD_CONCURRENCY, async (target, index) => {
      const bind = bindings[index];
      const build = builds[index];
      if (!bind || !build) throw new Error(`Missing binding for ${target.surface.id}`);
      requireAssets(build);
      const live = await livePaywall(context.api, bind.paywallId);
      const current = readTarget(project.superwallDir, sandbox);
      const section = target.surface.kind === "paywall" ? current.paywalls : current.funnels;
      const recorded = section[target.surface.id]?.[target.platform];
      const stores = catalogueOf(target)?.stores ?? {};
      const unsourced =
        recorded?.snapshot === build.snapshotId ? recorded.sourcePending : undefined;
      const stale = needsWork(build.snapshotId, recorded?.snapshot, live.snapshotId);
      const storesChanged =
        !stale &&
        storesDiffer(
          versionProducts(build.products, target.platform, stores, build.billingPlans),
          await pushedProducts(context.api, bind.paywallId, build.snapshotId),
          build.billingPlans !== undefined,
        );
      const changed = unsourced !== undefined || stale || storesChanged;
      return {
        target,
        bind,
        build,
        live: live.version,
        changed,
        pending: !changed && live.snapshotId !== build.snapshotId,
        unsourced: storesChanged ? undefined : unsourced,
        stores,
        rename: nameDrift(build.name, live.name),
      };
    });
    const modified = prepared.filter((entry) => entry.changed).length;
    spin?.stop(
      `${pc.bold(`Built ${label}`)} ${pc.dim(`${modified} modified · ${prepared.length - modified} unchanged`)} ${took(at)}`,
    );
    return { prepared, multi, unbound };
  } catch (error) {
    spin?.stop(pc.red(`Building ${label} failed`));
    throw error;
  }
}

async function pushVersion(
  context: PushContext,
  input: {
    target: SurfaceTarget;
    bind: ResolvedBinding;
    build: Prepared["build"];
    stores: ProductStores;
    wasLive?: number;
    promoting: boolean;
    frameworkVersion: string;
  },
  lines: string[],
  note: (message: string) => void,
): Promise<number> {
  const { target, bind, build } = input;
  const assets = requireAssets(build);
  lines.push(
    assets.length > 0
      ? `Built ${pc.dim(`${kb(build.bytes)} html + ${weight(build.assetBytes ?? 0)} assets`)}`
      : `Built ${pc.dim(`${kb(build.bytes)} · ${build.snapshotId.slice(0, 8)}`)}`,
  );

  const teleportPages = build.teleportPages ?? [];
  if (teleportPages.length > 0) {
    const bytes = teleportPages.reduce((total, page) => total + Buffer.byteLength(page.html), 0);
    lines.push(`Teleport pages ${pc.dim(`${teleportPages.length} pre-rendered (${kb(bytes)})`)}`);
  }
  for (const warning of build.warnings ?? []) lines.push(pc.yellow(warning));

  note("Syncing assets");
  const synced = await timed(() =>
    syncAssets({ api: context.api, paywallId: bind.paywallId, assets }),
  );
  if (assets.length > 0) {
    const noun = assets.length === 1 ? "asset" : "assets";
    lines.push(
      synced.value.uploaded > 0
        ? `${assets.length} ${noun} ${pc.dim(`(${weight(synced.value.totalBytes)})`)}, ${synced.value.uploaded} uploaded ${synced.took}`
        : `Assets up to date ${pc.dim(`(${assets.length} ${noun})`)} ${synced.took}`,
    );
  }

  const products = versionProducts(
    build.products,
    target.platform,
    input.stores,
    build.billingPlans,
  );
  const elsewhere = products.filter((product) => product.store !== platformStore(target.platform));
  if (elsewhere.length > 0) {
    lines.push(
      `Products ${pc.dim(elsewhere.map((product) => `${product.reference_name} → ${product.store}`).join(", "))}`,
    );
  }

  note("Pushing");
  const push = await timed(() =>
    pushPaywallVersion(context.api, bind.paywallId, {
      html: build.html,
      surface: target.surface.id,
      assets: synced.value.assets,
      products,
      settings: build.settings,
      locales: build.locales,
      frameworkVersion: input.frameworkVersion,
      teleportPages,
    }),
  );
  lines.push(
    `${pushedLine({
      version: push.value.version,
      snapshotId: push.value.snapshot_id ?? build.snapshotId,
      live: input.wasLive,
      promoting: input.promoting,
    })} ${push.took}`,
  );
  return push.value.version;
}

function campaignApps(
  apps: Record<string, string>,
  flags: readonly string[],
): Record<string, string> {
  const only = parsePlatformFlags(flags).map((entry) => platformFor(apps, entry) ?? entry);
  if (only.length === 0) return apps;
  return Object.fromEntries(Object.entries(apps).filter(([platform]) => only.includes(platform)));
}

function pushedPlatforms(
  apps: Record<string, string>,
  surfaces: readonly FrameworkSurface[],
  declared: DeclaredPlatforms,
  flags: readonly string[],
): string[] | undefined {
  const only = parsePlatformFlags(flags);
  if (only.length > 0) return only.map((entry) => platformFor(apps, entry) ?? entry);
  const known = Object.keys(apps);
  const pushed = new Set<string>();
  for (const surface of surfaces) {
    const wanted = declared[surfaceKey(surface)];
    if (wanted !== undefined) for (const platform of wanted) pushed.add(platform);
    else if (known.length === 1 && known[0] !== undefined) pushed.add(known[0]);
    else return undefined;
  }
  return [...pushed];
}

export async function runPushPipeline(context: PushContext, options: PushOptions): Promise<void> {
  const dir = resolveProjectDir(options.dir);
  const framework = await (options.load ?? resolveFramework)(dir);
  const project = requireProject(framework.discoverProject(dir), dir);
  const installed = frameworkVersion(dir);
  const declarations = await collectProjectDeclarations(framework, project.root);
  writeProjectTypes(project, declarations.products);
  writeProjectScaffold({
    root: project.root,
    superwallDir: project.superwallDir,
    frameworkVersion: installed,
  });
  const surfaces = selectSurfaces(project, options.ids ?? []);
  const skippedDirs = skippedDiagnostics(project);
  const pushingEverything = parseIds(options.ids ?? []).length === 0;
  requireClean(surfaces, pushingEverything ? skippedDirs : []);
  const publishNote = resolveNote(options.message);

  const sandbox = await sandboxFor(project.superwallDir, options.sandbox, options.branch);

  ui.intro(`Superwall ${pc.dim(`v${VERSION}`)}`);
  if (sandbox !== undefined) ui.info(sandboxLine(sandbox));
  if (!pushingEverything) for (const problem of skippedDirs) ui.warn(problem);

  const appsInLock = readTarget(project.superwallDir, sandbox).apps;
  const resources = pushingEverything ? await framework.loadResources?.(project) : undefined;
  const sandboxState =
    sandbox === undefined ? undefined : readLock(project.superwallDir).sandboxes?.[sandbox];
  const declared =
    (resources?.products?.length ?? 0) > 0 ||
    (resources?.campaigns?.length ?? 0) > 0 ||
    (resources?.diagnostics.length ?? 0) > 0;
  if (declared && sandboxState === undefined) {
    ui.warn(
      "products/ and campaigns/ are pushed into a sandbox only — `superwall sandbox create` makes one, `superwall deploy` takes them to production.",
    );
  }
  if (declared && sandboxState !== undefined && (resources?.diagnostics.length ?? 0) > 0) {
    throw new Error(
      `Fix these before pushing products and campaigns:\n${(resources?.diagnostics ?? []).map((line) => `  ${line}`).join("\n")}`,
    );
  }
  const applyProducts = async (): Promise<void> => {
    if (sandbox === undefined || sandboxState === undefined || !resources?.products?.length) return;
    await pushProducts(
      context.api,
      {
        superwallDir: project.superwallDir,
        sandbox,
        projectId: sandboxState.projectId,
        products: resources.products,
      },
      (line) => ui.step(line),
    );
  };
  const renames = await resolveRenames({
    superwallDir: project.superwallDir,
    surfaces: project.surfaces,
    selected: surfaces,
    platforms: pushedPlatforms(
      appsInLock,
      surfaces,
      declarations.platforms,
      options.platforms ?? [],
    ),
    existing: options.existing === true,
    declared: parseRenameFlags(options.renames ?? []),
    choose: context.interactive ? pickRenameOption : undefined,
    chooseStale: context.interactive ? pickStaleOption : undefined,
    notice: (message) => ui.warn(message),
    sandbox,
  });
  for (const pair of renames.renamed) {
    ui.step(
      `${pair.kind}/${pair.to} keeps ${describeBindings(pair.bindings)} (renamed from ${pair.from})`,
    );
  }
  for (const orphan of renames.dropped) {
    ui.step(
      `${orphan.kind}/${orphan.id} removed from superwall.lock · ${describeBindings(orphan.bindings)} untouched on Superwall`,
    );
  }

  const source = await collectSourceFiles(project.superwallDir);

  const outcomes: PushOutcome[] = [];
  const external = new Set<string>();

  for (const finding of lintDesignTokens(project, surfaces)) ui.warn(formatTokenFinding(finding));

  const { prepared, multi, unbound } = await prepare(context, {
    framework,
    project,
    surfaces,
    declared: declarations.platforms,
    platforms: options.platforms ?? [],
    existing: options.existing === true,
    source,
    frameworkVersion: installed,
    overwriteSource: options.overwriteSource === true,
    sandbox,
    beforeCatalogue: applyProducts,
  });
  for (const target of unbound) {
    ui.step(
      `${targetLabel(target, multi)} skipped ${pc.dim("(not on Superwall yet; --existing never creates one)")}`,
    );
  }

  for (const entry of prepared) {
    for (const source of entry.build.externalSources ?? []) external.add(source);
  }
  const changed = prepared.filter((entry) => entry.changed);
  const skipped = prepared.length - changed.length;
  const pending = options.promote ? prepared.filter((entry) => entry.pending) : [];
  const pendingHint = pendingPromoteWarning(
    pending.map((entry) => ({ id: entry.target.surface.id, platform: entry.target.platform })),
    multi,
  );
  if (pendingHint) ui.warn(pendingHint);

  if (changed.length > 0) {
    if (!source.ok) throw new Error(source.reason);
    await assertGit();
  }
  const files = source.ok ? source.files : [];

  for (const { target, bind, build, live: wasLive, unsourced, stores, rename } of changed) {
    const { surface } = target;
    let version = 0;
    let live = false;

    await group(context.outputMode, targetLabel(target, multi), async (note) => {
      const lines: string[] = [`${BIND_VERB[bind.source]} paywall ${bind.paywallId}`];
      if (unsourced === undefined) {
        version = await pushVersion(
          context,
          {
            target,
            bind,
            build,
            stores,
            wasLive,
            promoting: options.promote,
            frameworkVersion: installed,
          },
          lines,
          note,
        );
        writeSnapshot(
          project.superwallDir,
          surface.kind,
          surface.id,
          target.platform,
          { snapshot: build.snapshotId, sourcePending: version },
          sandbox,
        );
      } else {
        version = unsourced;
        lines.push(`Finishing version ${version} ${pc.dim("(its source never landed)")}`);
      }

      note("Pushing source");
      const pushed = await timed(() =>
        pushSource({
          api: context.api,
          superwallDir: project.superwallDir,
          paywallId: bind.paywallId,
          applicationId: bind.applicationId,
          version,
          files,
          framework: installed,
          surface: surface.id,
          kind: surface.kind,
          snapshotId: build.snapshotId,
          cli: VERSION,
          note: publishNote,
          external: [...(build.externalSources ?? [])].sort(),
          overwrite: options.overwriteSource,
        }),
      );
      writeSnapshot(
        project.superwallDir,
        surface.kind,
        surface.id,
        target.platform,
        { snapshot: build.snapshotId },
        sandbox,
      );
      const sha = pc.dim(pushed.value.commitSha.slice(0, 7));
      lines.push(
        `Source ${pushed.value.status === "unchanged" ? "unchanged" : "pushed"} ${sha} ${pushed.took}`,
      );

      if (options.promote) {
        note("Promoting");
        const promo = await timed(() =>
          promotePaywallVersion(context.api, bind.paywallId, { version }),
        );
        lines.push(`${transition(wasLive, promo.value.version)} ${promo.took}`);
        live = true;
      }

      if (rename) {
        const renamed = await timed(() => renamePaywall(context.api, bind.paywallId, rename.to));
        lines.push(`${renamedLine(rename)} ${renamed.took}`);
      }

      return lines;
    });

    outcomes.push({ id: targetLabel(target, multi), version, live });
  }

  const renamedOnly = prepared.filter((entry) => !entry.changed && entry.rename !== undefined);
  for (const { target, bind, rename } of renamedOnly) {
    if (!rename) continue;
    await group(context.outputMode, targetLabel(target, multi), async () => {
      const renamed = await timed(() => renamePaywall(context.api, bind.paywallId, rename.to));
      return [`${renamedLine(rename)} ${renamed.took}`];
    });
  }

  const unboundSurfaces = renames.dropped.length > 0 || renames.renamed.length > 0;
  if (unboundSurfaces && !options.source && prepared.length === 0) {
    ui.warn(
      "No paywall here is on Superwall to push the source through, so the removed folders stay in the app's shared source for now.",
    );
  }
  if (options.source || (unboundSurfaces && prepared.length > 0)) {
    await pushSourceAlone(context, {
      project,
      prepared,
      synced: new Set(
        renames.renamed.length > 0 ? [] : changed.map((entry) => entry.bind.applicationId),
      ),
      multi,
      files: source,
      framework: installed,
      note: publishNote,
      overwrite: options.overwriteSource,
    });
  }

  if (sandbox !== undefined && sandboxState !== undefined && resources?.campaigns?.length) {
    await pushCampaigns(
      context.api,
      {
        superwallDir: project.superwallDir,
        sandbox,
        projectId: sandboxState.projectId,
        apps: campaignApps(readTarget(project.superwallDir, sandbox).apps, options.platforms ?? []),
        campaigns: resources.campaigns,
        explicitPlatforms: parsePlatformFlags(options.platforms ?? []).map(
          (entry) => platformFor(readTarget(project.superwallDir, sandbox).apps, entry) ?? entry,
        ),
      },
      (line) => ui.step(line),
    );
  }

  warnNotPortable(external);
  summary(outcomes, skipped, options.promote, renamedOnly.length, sandbox);
}

export const sandboxLine = (sandbox: string): string =>
  `Sandbox ${pc.bold(sandbox)} ${pc.dim("· production is untouched")}`;

async function pushSourceAlone(
  context: PushContext,
  input: {
    project: FrameworkProject;
    prepared: readonly Prepared[];
    synced: ReadonlySet<string>;
    multi: boolean;
    files: Awaited<ReturnType<typeof collectSourceFiles>>;
    framework: string;
    note: string | undefined;
    overwrite: boolean | undefined;
  },
): Promise<void> {
  if (input.prepared.length === 0) {
    throw new Error(
      "--source needs a paywall that is already on Superwall to push the source through.",
    );
  }
  const through = new Map<string, Prepared>();
  for (const entry of input.prepared) {
    const { applicationId } = entry.bind;
    if (!input.synced.has(applicationId) && !through.has(applicationId))
      through.set(applicationId, entry);
  }
  if (through.size === 0) return;
  if (!input.files.ok) throw new Error(input.files.reason);
  await assertGit();
  const files = input.files.files;

  for (const { bind, target } of through.values()) {
    const label = input.multi ? `Project source · ${target.platform}` : "Project source";
    await group(context.outputMode, label, async () => {
      const pushed = await timed(() =>
        pushProjectSource({
          api: context.api,
          superwallDir: input.project.superwallDir,
          paywallId: bind.paywallId,
          applicationId: bind.applicationId,
          files,
          framework: input.framework,
          cli: VERSION,
          note: input.note,
          overwrite: input.overwrite,
        }),
      );
      const sha = pc.dim(pushed.value.commitSha.slice(0, 7));
      return [
        `Source ${pushed.value.status === "unchanged" ? "unchanged" : "pushed"} ${sha} ${pushed.took}`,
      ];
    });
  }
}

interface PushInput {
  args: { dir: string | undefined };
  flags: {
    id: string[];
    platform: string[];
    rename: string[];
    message: string | undefined;
    overwriteSource: boolean;
    existing: boolean;
    source: boolean;
    sandbox: string | undefined;
  };
}

export async function runPush(
  ctx: CommandContext,
  { args, flags }: PushInput,
  promote: boolean,
): Promise<void> {
  const api = await requireApi(ctx.interactive);
  await runPushPipeline(
    { api, interactive: ctx.interactive, outputMode: ctx.outputMode },
    {
      promote,
      dir: args.dir,
      ids: flags.id,
      platforms: flags.platform,
      renames: flags.rename,
      message: flags.message,
      overwriteSource: flags.overwriteSource,
      existing: flags.existing,
      source: flags.source,
      sandbox: flags.sandbox,
    },
  );
}

const isPlatformName = (value: string): boolean => (PLATFORMS as readonly string[]).includes(value);
