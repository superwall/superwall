import assert from "node:assert/strict";
import { test } from "node:test";
import { formatLock, NewerLockError, type LockFile } from "@/core/paywalls/project/lock";
import {
  classifyPath,
  isOtherSurfaceDir,
  isSurfaceRoot,
  listAddedSurfaces,
  listReboundSurfaces,
  listRemovedSurfaces,
  mergeLockText,
  SourceLockUnreadableError,
  surfaceDirOf,
  surfaceKindOf,
  surfaceOf,
} from "@/core/paywalls/source/scope";

const scope = { kind: "paywall" as const, id: "a" };

const lock = (over: Partial<LockFile> = {}): LockFile => ({
  version: 1,
  apps: { ios: "42" },
  paywalls: {},
  funnels: {},
  ...over,
});

const merged = (theirs: string | undefined, mine: LockFile) =>
  JSON.parse(mergeLockText(theirs, formatLock(mine), scope));

test("paths split into the pushed surface, other surfaces, shared files and derived files", () => {
  assert.equal(classifyPath("paywalls/a/app/index.tsx", scope), "own");
  assert.equal(classifyPath("paywalls/a/config.ts", scope), "own");
  assert.equal(classifyPath("paywalls/b/app/index.tsx", scope), "other");
  assert.equal(classifyPath("funnels/a/config.ts", scope), "other");
  assert.equal(classifyPath("components/button.tsx", scope), "shared");
  assert.equal(classifyPath("package.json", scope), "shared");
  assert.equal(classifyPath("paywalls/readme.md", scope), "shared");
  assert.equal(classifyPath("superwall.lock", scope), "derived");
  assert.equal(classifyPath("superwall.d.ts", scope), "derived");
  assert.equal(classifyPath("paywalls/a/superwall.lock", scope), "own");
});

test("a surface is named only by a file inside its directory", () => {
  assert.deepEqual(surfaceOf("funnels/onboarding/app/index.tsx"), {
    kind: "funnel",
    id: "onboarding",
  });
  assert.equal(surfaceOf("paywalls/a"), undefined);
  assert.equal(surfaceOf("assets/paywalls/a/x.png"), undefined);
});

test("only another surface's directory is kept when the tree is rebuilt", () => {
  assert.equal(isOtherSurfaceDir("paywalls", "b", scope), true);
  assert.equal(isOtherSurfaceDir("funnels", "a", scope), true);
  assert.equal(isOtherSurfaceDir("paywalls", "a", scope), false);
  assert.equal(isOtherSurfaceDir("components", "b", scope), false);
});

test("the merged lock keeps other surfaces from theirs and takes the pushed one from mine", () => {
  const theirs = formatLock(
    lock({
      apps: { ios: "42", android: "43" },
      paywalls: {
        a: { ios: { paywallId: "1", snapshot: "theirs" } },
        b: { ios: { paywallId: "2", snapshot: "theirs-b" } },
      },
      funnels: { f: { web: { paywallId: "3" } } },
      origins: {
        "paywall/a": { paywallId: "1", url: "theirs" },
        "paywall/b": { paywallId: "2", url: "b" },
      },
    }),
  );

  const result = merged(
    theirs,
    lock({
      apps: { ios: "42" },
      paywalls: {
        a: { ios: { paywallId: "1", snapshot: "mine", sourcePending: 4 } },
        b: { ios: { paywallId: "2", snapshot: "stale-b" } },
      },
      origins: { "paywall/a": { paywallId: "1", url: "mine" } },
      sources: { "org1-app42": "f".repeat(40) },
    }),
  );

  assert.deepEqual(result.apps, { ios: "42", android: "43" });
  assert.deepEqual(result.paywalls.a, {
    ios: { paywallId: "1", snapshot: "mine", sourcePending: 4 },
  });
  assert.deepEqual(result.paywalls.b, { ios: { paywallId: "2", snapshot: "theirs-b" } });
  assert.deepEqual(result.funnels, { f: { web: { paywallId: "3" } } });
  assert.deepEqual(result.origins, {
    "paywall/a": { paywallId: "1", url: "mine" },
    "paywall/b": { paywallId: "2", url: "b" },
  });
  assert.equal(result.sources, undefined);
});

test("a platform bound to a different app in the repo keeps the repo's app and bindings for it", () => {
  const theirs = formatLock(
    lock({
      apps: { ios: "42", android: "43" },
      paywalls: {
        a: { android: { paywallId: "7", snapshot: "theirs-a" } },
        b: { android: { paywallId: "8", snapshot: "theirs-b" } },
      },
    }),
  );

  const result = merged(
    theirs,
    lock({
      apps: { ios: "42", android: "77" },
      paywalls: {
        a: {
          ios: { paywallId: "1", snapshot: "mine" },
          android: { paywallId: "70", snapshot: "mine-a" },
        },
      },
    }),
  );

  assert.deepEqual(result.apps, { ios: "42", android: "43" });
  assert.deepEqual(result.paywalls.a, {
    android: { paywallId: "7", snapshot: "theirs-a" },
    ios: { paywallId: "1", snapshot: "mine" },
  });
  assert.deepEqual(result.paywalls.b, { android: { paywallId: "8", snapshot: "theirs-b" } });
});

test("a pushed surface the pusher has no entry or origin for is dropped from the merged lock", () => {
  const theirs = formatLock(
    lock({
      paywalls: { a: { ios: { paywallId: "1" } }, b: { ios: { paywallId: "2" } } },
      origins: { "paywall/a": { paywallId: "1", url: "x" } },
    }),
  );

  const result = merged(theirs, lock());

  assert.deepEqual(Object.keys(result.paywalls), ["b"]);
  assert.equal(result.origins, undefined);
});

test("with no lock in the repo the merged lock is mine", () => {
  const mine = lock({
    paywalls: { a: { ios: { paywallId: "1" } } },
    sources: { repo: "a".repeat(40) },
  });
  const expected = formatLock({
    version: 1,
    apps: mine.apps,
    paywalls: mine.paywalls,
    funnels: {},
  });

  assert.equal(mergeLockText(undefined, formatLock(mine), scope), expected);
});

test("an unreadable lock in the repo is refused, never read as having no bindings", () => {
  const mine = lock({
    paywalls: { a: { ios: { paywallId: "1" } } },
    sources: { repo: "a".repeat(40) },
  });
  const expected = formatLock({
    version: 1,
    apps: mine.apps,
    paywalls: mine.paywalls,
    funnels: {},
  });

  for (const theirs of [
    '{"version":1,"apps":{"ios":"42"},"paywalls":{"b"',
    "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> x\n",
  ]) {
    assert.throws(() => mergeLockText(theirs, formatLock(mine), scope), SourceLockUnreadableError);
    assert.equal(
      mergeLockText(theirs, formatLock(mine), scope, { replaceUnreadable: true }),
      expected,
    );
  }
});

test("a lock from a newer CLI in the repo stops the merge rather than being downgraded", () => {
  const newer = JSON.stringify({ version: 2, apps: {}, paywalls: {}, funnels: {} });

  assert.throws(() => mergeLockText(newer, formatLock(lock()), scope), NewerLockError);
});

test("a lock of mine that can't be read is passed through untouched", () => {
  assert.equal(mergeLockText(formatLock(lock()), "broken", scope), "broken");
});

test("only paywalls and funnels are surface roots", () => {
  assert.equal(isSurfaceRoot("paywalls"), true);
  assert.equal(isSurfaceRoot("funnels"), true);
  assert.equal(isSurfaceRoot("components"), false);
});

test("an artifact owns everything in its repo, whatever a directory is called", () => {
  const scope = { kind: "artifact", id: "churn" } as const;
  assert.equal(classifyPath("paywalls/x/app/index.tsx", scope), "own");
  assert.equal(classifyPath("superwall.lock", scope), "own");
  assert.equal(classifyPath("superwall.d.ts", scope), "own");
  assert.equal(classifyPath("src/worker.ts", scope), "own");
  assert.equal(classifyPath("superwall.artifact.json", scope), "derived");
  assert.equal(isSurfaceRoot("paywalls", scope), false);
  assert.equal(isSurfaceRoot("paywalls"), true);
  assert.equal(isOtherSurfaceDir("paywalls", "x", scope), false);
});

test("a project source push owns only the shared files and keeps every surface as the repo has it", () => {
  const project = { kind: "project" as const };
  assert.equal(classifyPath("design/tokens.css", project), "shared");
  assert.equal(classifyPath("paywalls/a/app/index.tsx", project), "other");
  assert.equal(classifyPath("superwall.lock", project), "derived");
  assert.equal(isOtherSurfaceDir("paywalls", "a", project), true);
  assert.equal(isOtherSurfaceDir("design", "a", project), false);

  const theirs = formatLock(
    lock({
      paywalls: { a: { ios: { paywallId: "1", snapshot: "theirs" } } },
      origins: { "paywall/a": { paywallId: "1", url: "theirs" } },
    }),
  );
  const mine = formatLock(
    lock({
      apps: { ios: "42", android: "43" },
      paywalls: { a: { ios: { paywallId: "1", snapshot: "mine" } } },
    }),
  );
  const merged = mergeLockText(theirs, mine, project);
  assert.match(merged, /"snapshot": "theirs"/);
  assert.match(merged, /"android": "43"/);
  assert.match(merged, /"origins"/);
  assert.doesNotMatch(mergeLockText(formatLock(lock()), mine, project), /"origins"/);
});

test("a project push into a repo with no lock, or over an unreadable one, binds no paywall, funnel or origin", () => {
  const project = { kind: "project" as const };
  const mine = formatLock(
    lock({
      apps: { ios: "42" },
      paywalls: { a: { ios: { paywallId: "1", snapshot: "mine" } } },
      funnels: { f: { web: { paywallId: "2", snapshot: "mine" } } },
      origins: { "paywall/a": { paywallId: "1", url: "mine" } },
    }),
  );
  for (const merged of [
    mergeLockText(undefined, mine, project),
    mergeLockText("{ truncated", mine, project, { replaceUnreadable: true }),
  ]) {
    const parsed = JSON.parse(merged) as LockFile;
    assert.deepEqual(parsed.apps, { ios: "42" });
    assert.deepEqual(parsed.paywalls, {});
    assert.deepEqual(parsed.funnels, {});
    assert.equal(parsed.origins, undefined);
  }
  assert.match(mergeLockText(undefined, mine, { kind: "paywall", id: "a" }), /"origins"/);
});

const pushed = { ios: { paywallId: "1", snapshot: "new" } };

test("a former name of the pushed paywall leaves the repo's lock", () => {
  const theirs = formatLock(
    lock({
      apps: { ios: "42", android: "43" },
      paywalls: {
        old: { ios: { paywallId: "1", snapshot: "old" } },
        both: { ios: { paywallId: "1" }, android: { paywallId: "9" } },
        b: { ios: { paywallId: "2" } },
      },
      funnels: { old: { ios: { paywallId: "1" } } },
    }),
  );

  const result = merged(theirs, lock({ paywalls: { a: pushed } }));

  assert.deepEqual(result.paywalls, {
    both: { android: { paywallId: "9" } },
    b: { ios: { paywallId: "2" } },
    a: pushed,
  });
  assert.deepEqual(result.funnels, { old: { ios: { paywallId: "1" } } });
});

const synced = lock({
  paywalls: {
    a: { ios: { paywallId: "1", snapshot: "old" } },
    gone: { ios: { paywallId: "2", snapshot: "s" } },
    renamed: { ios: { paywallId: "3" } },
    edited: { ios: { paywallId: "4", snapshot: "s" } },
  },
  funnels: { gone: { ios: { paywallId: "5" } }, kept: { ios: { paywallId: "6" } } },
});

const mineAfterRemoving = lock({
  paywalls: { a: pushed, "new-name": { ios: { paywallId: "3" } } },
  funnels: { kept: { ios: { paywallId: "6" } } },
});

test("a binding removed here since the sync point leaves the repo's lock", () => {
  const theirs = lock({
    ...synced,
    paywalls: {
      ...synced.paywalls,
      edited: { ios: { paywallId: "4", snapshot: "theirs" } },
      added: { ios: { paywallId: "7" } },
    },
  });

  const result = JSON.parse(
    mergeLockText(formatLock(theirs), formatLock(mineAfterRemoving), scope, {
      base: formatLock(synced),
      application: "42",
    }),
  );

  assert.deepEqual(result.paywalls, {
    a: pushed,
    renamed: { ios: { paywallId: "3" } },
    edited: { ios: { paywallId: "4", snapshot: "theirs" } },
    added: { ios: { paywallId: "7" } },
  });
  assert.deepEqual(result.funnels, { kept: { ios: { paywallId: "6" } } });
});

test("a binding the repo gave another platform since the sync point is kept", () => {
  const theirs = lock({
    ...synced,
    paywalls: {
      ...synced.paywalls,
      gone: { ...synced.paywalls.gone, android: { paywallId: "8" } },
    },
  });

  const result = JSON.parse(
    mergeLockText(formatLock(theirs), formatLock(mineAfterRemoving), scope, {
      base: formatLock(synced),
      application: "42",
    }),
  );

  assert.deepEqual(result.paywalls.gone, {
    ios: { paywallId: "2", snapshot: "s" },
    android: { paywallId: "8" },
  });
});

test("without a readable sync point nothing is removed from the repo's lock", () => {
  for (const base of [undefined, "{"]) {
    const result = JSON.parse(
      mergeLockText(formatLock(synced), formatLock(mineAfterRemoving), scope, {
        base,
        application: "42",
      }),
    );

    assert.deepEqual(Object.keys(result.paywalls).sort(), ["a", "edited", "gone", "renamed"]);
    assert.deepEqual(Object.keys(result.funnels).sort(), ["gone", "kept"]);
  }
});

test("a project push carries removed bindings too", () => {
  const result = JSON.parse(
    mergeLockText(
      formatLock(synced),
      formatLock(mineAfterRemoving),
      { kind: "project" },
      {
        base: formatLock(synced),
        application: "42",
      },
    ),
  );

  assert.deepEqual(Object.keys(result.paywalls).sort(), ["a", "renamed"]);
  assert.deepEqual(result.paywalls.a, synced.paywalls.a);
  assert.deepEqual(Object.keys(result.funnels), ["kept"]);
});

test("a binding on a platform pull never brought in stays in the repo's lock", () => {
  const both = lock({
    apps: { ios: "42", android: "43" },
    paywalls: {
      a: { ios: { paywallId: "1", snapshot: "old" } },
      droid: { android: { paywallId: "8", snapshot: "s" } },
      gone: { ios: { paywallId: "2", snapshot: "s" } },
    },
  });
  const cases: { name: string; mine: Record<string, string> }[] = [
    { name: "a platform left out with --platform", mine: { ios: "42" } },
    { name: "a platform bound to another app here", mine: { ios: "42", android: "99" } },
  ];
  for (const { name, mine } of cases) {
    const result = JSON.parse(
      mergeLockText(
        formatLock(both),
        formatLock(lock({ apps: mine, paywalls: { a: pushed } })),
        scope,
        { base: formatLock(both), application: "42" },
      ),
    );

    assert.deepEqual(
      result.paywalls,
      { a: pushed, droid: { android: { paywallId: "8", snapshot: "s" } } },
      name,
    );
  }
});

test("without the repo's app nothing is removed from the repo's lock", () => {
  const result = JSON.parse(
    mergeLockText(formatLock(synced), formatLock(mineAfterRemoving), scope, {
      base: formatLock(synced),
    }),
  );

  assert.deepEqual(Object.keys(result.funnels).sort(), ["gone", "kept"]);
});

const sourceFile = (path: string, content = "x") => ({ path, content: Buffer.from(content) });

const lockFile = (over: Partial<LockFile> = {}) =>
  sourceFile("superwall.lock", formatLock(lock(over)));

const atSyncPoint = [
  { kind: "paywall" as const, id: "a" },
  { kind: "paywall" as const, id: "gone" },
  { kind: "paywall" as const, id: "kept" },
  { kind: "funnel" as const, id: "old" },
];

const binding = { ios: { paywallId: "9", snapshot: "s" } };

test("a synced surface is removed only when it has no local file and no lock entry", () => {
  const files = [sourceFile("paywalls/kept/app/index.tsx"), lockFile({ paywalls: { a: binding } })];
  assert.deepEqual(listRemovedSurfaces(atSyncPoint, files, { kind: "project" }, undefined), [
    { kind: "paywall", id: "gone" },
    { kind: "funnel", id: "old" },
  ]);
});

test("a folder named after an Object.prototype member is removed like any other", () => {
  const prototypeNames = [
    { kind: "paywall" as const, id: "constructor" },
    { kind: "funnel" as const, id: "toString" },
  ];
  assert.deepEqual(
    listRemovedSurfaces(prototypeNames, [lockFile()], { kind: "project" }, undefined),
    prototypeNames,
  );
});

test("a paywall push holds back only the old folder of another paywall's rename", () => {
  const files = [
    sourceFile("paywalls/a/app/index.tsx"),
    sourceFile("paywalls/renamed/app/index.tsx"),
    lockFile({ paywalls: { a: binding, renamed: { ios: { paywallId: "3" } } } }),
  ];
  const synced = formatLock(
    lock({
      paywalls: { gone: binding, kept: { ios: { paywallId: "3" } } },
      funnels: { old: binding },
    }),
  );
  assert.deepEqual(listRemovedSurfaces(atSyncPoint, files, scope, synced).map(surfaceDirOf), [
    "paywalls/gone",
    "funnels/old",
  ]);
});

test("a paywall push removes nothing without a readable lock at the sync point", () => {
  const files = [lockFile({ paywalls: { a: binding } })];
  assert.deepEqual(listRemovedSurfaces(atSyncPoint, files, scope, undefined), []);
  assert.deepEqual(listRemovedSurfaces(atSyncPoint, files, scope, "{nope"), []);
});

test("a funnel's lock entry keeps its folder, and a paywall entry of the same id does not", () => {
  const files = [
    lockFile({ funnels: { old: binding }, paywalls: { a: binding, gone: binding, kept: binding } }),
  ];
  assert.deepEqual(listRemovedSurfaces(atSyncPoint, files, { kind: "project" }, undefined), []);
  assert.deepEqual(
    listRemovedSurfaces([{ kind: "funnel", id: "gone" }], files, { kind: "project" }, undefined),
    [{ kind: "funnel", id: "gone" }],
  );
});

test("nothing is removed without a readable local lock, or for an artifact", () => {
  assert.deepEqual(listRemovedSurfaces(atSyncPoint, [], { kind: "project" }, undefined), []);
  assert.deepEqual(
    listRemovedSurfaces(
      atSyncPoint,
      [sourceFile("superwall.lock", "{nope")],
      { kind: "project" },
      undefined,
    ),
    [],
  );
  assert.deepEqual(
    listRemovedSurfaces(atSyncPoint, [lockFile()], { kind: "artifact", id: "x" }, undefined),
    [],
  );
});

test("surface folders map to their kind and back", () => {
  assert.equal(surfaceKindOf("paywalls"), "paywall");
  assert.equal(surfaceKindOf("funnels"), "funnel");
  assert.equal(surfaceKindOf("components"), undefined);
  assert.equal(surfaceDirOf({ kind: "funnel", id: "f" }), "funnels/f");
});

test("a local surface is added only when it is bound and missing from the sync point", () => {
  const files = [
    sourceFile("paywalls/renamed/app/index.tsx"),
    sourceFile("paywalls/kept/app/index.tsx"),
    sourceFile("paywalls/unbound/app/index.tsx"),
    sourceFile("funnels/new/config.ts"),
    lockFile({ paywalls: { renamed: binding, kept: binding }, funnels: { new: binding } }),
  ];
  assert.deepEqual(listAddedSurfaces(atSyncPoint, files, { kind: "project" }, "42"), [
    { kind: "paywall", id: "renamed" },
    { kind: "funnel", id: "new" },
  ]);
  assert.deepEqual(
    listAddedSurfaces(atSyncPoint, files.slice(0, 4), { kind: "project" }, "42"),
    [],
  );
});

test("only a project push adds surfaces, and only those bound to its own app", () => {
  const files = [
    sourceFile("paywalls/ios-one/app/index.tsx"),
    sourceFile("paywalls/android-only/app/index.tsx"),
    lockFile({
      apps: { ios: "42", android: "77" },
      paywalls: { "ios-one": binding, "android-only": { android: { paywallId: "3" } } },
    }),
  ];
  assert.deepEqual(listAddedSurfaces(atSyncPoint, files, { kind: "project" }, "42"), [
    { kind: "paywall", id: "ios-one" },
  ]);
  assert.deepEqual(listAddedSurfaces(atSyncPoint, files, { kind: "project" }, "77"), [
    { kind: "paywall", id: "android-only" },
  ]);
  assert.deepEqual(
    listAddedSurfaces(atSyncPoint, files, { kind: "paywall", id: "ios-one" }, "42"),
    [],
  );
  assert.deepEqual(listAddedSurfaces(atSyncPoint, files, { kind: "project" }, undefined), []);
});

test("a removed surface's entry leaves the repo's lock even when another app also binds it", () => {
  const both = { ios: { paywallId: "9" }, android: { paywallId: "3" } };
  const theirs = formatLock(
    lock({ apps: { ios: "42", android: "77" }, paywalls: { gone: both, kept: binding } }),
  );
  const mine = formatLock(
    lock({ apps: { ios: "42", android: "77" }, paywalls: { kept: binding } }),
  );
  const removed = [{ kind: "paywall" as const, id: "gone" }];
  const result = JSON.parse(
    mergeLockText(theirs, mine, { kind: "project" }, { base: theirs, application: "42", removed }),
  ) as LockFile;
  assert.deepEqual(Object.keys(result.paywalls), ["kept"]);

  const kept = JSON.parse(
    mergeLockText(theirs, mine, { kind: "project" }, { base: theirs, application: "42" }),
  ) as LockFile;
  assert.deepEqual(Object.keys(kept.paywalls).sort(), ["gone", "kept"]);
});

test("a removed surface a teammate rebound since the sync point keeps its entry", () => {
  const base = formatLock(lock({ paywalls: { gone: binding } }));
  const rebound = { ios: { paywallId: "11" } };
  const theirs = formatLock(lock({ paywalls: { gone: rebound } }));
  const mine = formatLock(lock());
  const result = JSON.parse(
    mergeLockText(
      theirs,
      mine,
      { kind: "project" },
      {
        base,
        application: "42",
        removed: [{ kind: "paywall", id: "gone" }],
      },
    ),
  ) as LockFile;
  assert.deepEqual(result.paywalls.gone, rebound);
});

test("a removed surface counts as rebound when the repo binds it differently than at the sync point", () => {
  const removed = [
    { kind: "paywall" as const, id: "same" },
    { kind: "paywall" as const, id: "rebound" },
    { kind: "paywall" as const, id: "unbound" },
    { kind: "paywall" as const, id: "newly" },
    { kind: "funnel" as const, id: "constructor" },
  ];
  const base = formatLock(
    lock({ paywalls: { same: binding, rebound: binding, unbound: binding } }),
  );
  const theirs = formatLock(
    lock({ paywalls: { same: binding, rebound: { ios: { paywallId: "11" } }, newly: binding } }),
  );
  assert.deepEqual(listReboundSurfaces(removed, theirs, base).map(surfaceDirOf), [
    "paywalls/rebound",
    "paywalls/newly",
  ]);
  assert.deepEqual(listReboundSurfaces(removed, theirs, undefined).map(surfaceDirOf), [
    "paywalls/same",
    "paywalls/rebound",
    "paywalls/newly",
  ]);
  assert.deepEqual(listReboundSurfaces(removed, undefined, base), []);
  assert.deepEqual(listReboundSurfaces(removed, "{nope", base), []);
});

test("a project push carries an added surface's lock entry and drops the name it replaced", () => {
  const theirs = formatLock(
    lock({ paywalls: { old: binding, other: { ios: { paywallId: "5" } } } }),
  );
  const mine = formatLock(
    lock({
      paywalls: { renamed: binding, other: { ios: { paywallId: "5" } } },
      origins: { "paywall/renamed": { paywallId: "9", url: "https://x" } },
    }),
  );
  const result = JSON.parse(
    mergeLockText(
      theirs,
      mine,
      { kind: "project" },
      { added: [{ kind: "paywall", id: "renamed" }] },
    ),
  ) as LockFile;
  assert.deepEqual(Object.keys(result.paywalls).sort(), ["other", "renamed"]);
  assert.deepEqual(result.paywalls.renamed, binding);
  assert.deepEqual(result.origins, { "paywall/renamed": { paywallId: "9", url: "https://x" } });

  const untouched = JSON.parse(mergeLockText(theirs, mine, { kind: "project" })) as LockFile;
  assert.deepEqual(Object.keys(untouched.paywalls).sort(), ["old", "other"]);
});

test("products, campaigns and sandboxes survive a merge with the source repo's lock", () => {
  const sandbox = {
    id: "9",
    projectId: "1",
    apps: {},
    keys: {},
    paywalls: {},
    funnels: {},
  } as never;
  const theirs = formatLock(
    lock({ products: { a: { id: "1" } } as never, sandboxes: { old: sandbox } }),
  );
  const result = merged(
    theirs,
    lock({ campaigns: { c: { ios: { id: "5" } } } as never, sandboxes: { fresh: sandbox } }),
  );
  assert.deepEqual(result.products, { a: { id: "1" } });
  assert.equal(result.campaigns.c.ios.id, "5");
  assert.deepEqual(Object.keys(result.sandboxes), ["old", "fresh"]);
});

test("a merge keeps other platforms' campaign ids and other sandboxes' bindings", () => {
  const theirSandbox = {
    id: "9",
    projectId: "1",
    apps: {},
    keys: {},
    paywalls: { welcome: { ios: { paywallId: "20" } } },
    funnels: {},
  };
  const theirs = formatLock(
    lock({
      campaigns: { onboarding: { ios: { id: "5" }, android: { id: "6" } } } as never,
      sandboxes: { team: theirSandbox } as never,
    }),
  );
  const mine = lock({
    campaigns: { onboarding: { ios: { id: "7" } } } as never,
    sandboxes: { team: { ...theirSandbox, paywalls: {} } } as never,
  });
  const result = JSON.parse(
    mergeLockText(theirs, formatLock(mine), { kind: "paywall", id: "welcome" }),
  ) as LockFile;
  assert.equal(result.campaigns?.onboarding?.ios?.id, "7");
  assert.equal(result.campaigns?.onboarding?.android?.id, "6");
  assert.deepEqual(result.sandboxes?.team?.paywalls.welcome, { ios: { paywallId: "20" } });
});

test("a removed surface keeps a sandbox binding a teammate changed since the sync point, and counts as rebound", () => {
  const sandboxWith = (paywalls: Record<string, unknown>) =>
    ({ team: { id: "9", projectId: "1", apps: {}, keys: {}, paywalls, funnels: {} } }) as never;
  const removed = [{ kind: "paywall" as const, id: "gone" }];
  const base = formatLock(lock({ sandboxes: sandboxWith({ gone: { ios: { paywallId: "20" } } }) }));
  const rebound = { ios: { paywallId: "21" } };
  const theirs = formatLock(lock({ sandboxes: sandboxWith({ gone: rebound }) }));
  const mine = formatLock(lock({ sandboxes: sandboxWith({}) }));
  const kept = JSON.parse(
    mergeLockText(theirs, mine, { kind: "project" }, { base, application: "42", removed }),
  ) as LockFile;
  assert.deepEqual(kept.sandboxes?.team?.paywalls.gone, rebound);
  assert.deepEqual(listReboundSurfaces(removed, theirs, base).map(surfaceDirOf), ["paywalls/gone"]);

  const unchanged = JSON.parse(
    mergeLockText(base, mine, { kind: "project" }, { base, application: "42", removed }),
  ) as LockFile;
  assert.equal(unchanged.sandboxes?.team?.paywalls.gone, undefined);
  assert.deepEqual(listReboundSurfaces(removed, base, base), []);
});

test("resources and sandboxes changed only upstream since the sync point keep upstream's values", () => {
  const box = (id: string, apps: Record<string, string>) =>
    ({ id, projectId: "1", apps, keys: {}, paywalls: {}, funnels: {} }) as never;
  const base = formatLock(
    lock({
      products: { plus: { id: "1" } } as never,
      campaigns: { onboarding: { ios: { id: "5" } } } as never,
      sandboxes: { pricing: box("sbx_old", { ios: "101" }), gone: box("sbx_g", {}) },
    }),
  );
  const theirs = formatLock(
    lock({
      products: { plus: { id: "2" } } as never,
      campaigns: { onboarding: { ios: { id: "8" } } } as never,
      sandboxes: { pricing: box("sbx_new", { ios: "202" }) },
    }),
  );
  const result = JSON.parse(
    mergeLockText(theirs, base, scope, { base, application: "42" }),
  ) as LockFile;
  assert.deepEqual(result.products, { plus: { id: "2" } });
  assert.equal(result.campaigns?.onboarding?.ios?.id, "8");
  assert.equal(result.sandboxes?.pricing?.id, "sbx_new");
  assert.deepEqual(result.sandboxes?.pricing?.apps, { ios: "202" });
  assert.equal(result.sandboxes?.gone, undefined);

  const mine = lock({
    products: { plus: { id: "3" } } as never,
    campaigns: { onboarding: { ios: { id: "9" } } } as never,
    sandboxes: { pricing: box("sbx_mine", { ios: "303" }) },
  });
  const local = JSON.parse(
    mergeLockText(theirs, formatLock(mine), scope, { base, application: "42" }),
  ) as LockFile;
  assert.deepEqual(local.products, { plus: { id: "3" } });
  assert.equal(local.campaigns?.onboarding?.ios?.id, "9");
  assert.equal(local.sandboxes?.pricing?.id, "sbx_mine");
});

test("a production push keeps a sandbox rebind a teammate made, and keeps a local rebind", () => {
  const sandboxWith = (paywalls: Record<string, unknown>) =>
    ({ team: { id: "9", projectId: "1", apps: {}, keys: {}, paywalls, funnels: {} } }) as never;
  const base = formatLock(
    lock({ sandboxes: sandboxWith({ welcome: { ios: { paywallId: "20" } } }) }),
  );
  const theirs = formatLock(
    lock({ sandboxes: sandboxWith({ welcome: { ios: { paywallId: "21" } } }) }),
  );
  const welcome = { kind: "paywall" as const, id: "welcome" };
  const kept = JSON.parse(
    mergeLockText(theirs, base, welcome, { base, application: "42" }),
  ) as LockFile;
  assert.deepEqual(kept.sandboxes?.team?.paywalls.welcome, { ios: { paywallId: "21" } });

  const mine = formatLock(
    lock({ sandboxes: sandboxWith({ welcome: { ios: { paywallId: "22" } } }) }),
  );
  const local = JSON.parse(
    mergeLockText(theirs, mine, welcome, { base, application: "42" }),
  ) as LockFile;
  assert.deepEqual(local.sandboxes?.team?.paywalls.welcome, { ios: { paywallId: "22" } });
});
