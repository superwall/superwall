import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  needsWork,
  storesDiffer,
  requireClean,
  requireProject,
  resolveProjectDir,
  resolveProjectDirs,
  selectSurfaces,
  skippedDiagnostics,
} from "@/core/paywalls/pipeline/selection";
import { LAYOUT_HINT } from "@/core/paywalls/pipeline/output";
import type { FrameworkProject, FrameworkSurface } from "@/core/paywalls/project/framework";
import { selectRenderer } from "@/ui/select";

selectRenderer({ mode: "json" });

const surfaceOf = (id: string, kind: "paywall" | "funnel" = "paywall"): FrameworkSurface => ({
  kind,
  id,
  dir: `/tmp/${id}`,
  configFile: `/tmp/${id}/config.ts`,
  routes: [],
});

const projectOf = (over: Partial<FrameworkProject> = {}): FrameworkProject => ({
  root: "/tmp/app",
  superwallDir: "/tmp/app/superwall",
  marker: "package.json",
  packageName: "acme-paywalls",
  surfaces: [],
  diagnostics: [],
  ...over,
});

test("a marked project passes through unchanged", () => {
  const project = projectOf();
  assert.equal(requireProject(project, "/tmp/app"), project);
});

test("a package.json depending on superwall is what marks a project", () => {
  assert.doesNotThrow(() => requireProject(projectOf({ marker: "package.json" }), "/tmp/app"));
});

test("a markerless directory is rejected by name", () => {
  assert.throws(() => requireProject(projectOf({ marker: undefined }), "/tmp/elsewhere"), {
    message: /Not a superwall project: \/tmp\/elsewhere/,
  });
});

test("the rejection says what makes a directory a project", () => {
  assert.throws(() => requireProject(projectOf({ marker: undefined }), "/tmp/app"), {
    message: /package\.json here \(or in superwall\/\) that depends on superwall/,
  });
});

test('a project package named "superwall" is a hard error — Node would self-reference', () => {
  assert.throws(() => requireProject(projectOf({ packageName: "superwall" }), "/tmp/app"), {
    message: /is named "superwall"[\s\S]*self/,
  });
});

test("the name guard fires on a marked project", () => {
  assert.throws(
    () =>
      requireProject(projectOf({ marker: "package.json", packageName: "superwall" }), "/tmp/app"),
    { message: /is named "superwall"/ },
  );
});

test("a missing marker is reported before the name guard", () => {
  assert.throws(
    () => requireProject(projectOf({ marker: undefined, packageName: "superwall" }), "/tmp/app"),
    { message: /Not a superwall project/ },
  );
});

test("a project without a package.json at all is fine", () => {
  assert.doesNotThrow(() => requireProject(projectOf({ packageName: undefined }), "/tmp/app"));
});

test("requireClean lets a clean selection through", () => {
  assert.doesNotThrow(() => requireClean([surfaceOf("alpha"), surfaceOf("beta")]));
  assert.doesNotThrow(() => requireClean([{ ...surfaceOf("alpha"), diagnostics: [] }]));
});

test("requireClean refuses to publish a surface with diagnostics", () => {
  const dirty = {
    ...surfaceOf("alpha"),
    diagnostics: ["paywalls/alpha: app/Card.tsx is not a route"],
  };

  assert.throws(() => requireClean([dirty]), /app\/Card\.tsx is not a route/);
  assert.throws(() => requireClean([dirty]), /Publishing is immutable/);
});

test("requireClean reports every dirty surface at once, not just the first", () => {
  const one = { ...surfaceOf("alpha"), diagnostics: ["alpha is broken"] };
  const two = { ...surfaceOf("beta"), diagnostics: ["beta is broken"] };

  assert.throws(() => requireClean([one, two]), /alpha is broken[\s\S]*beta is broken/);
});

test("requireClean ignores surfaces that were not selected — a colleague's WIP never blocks you", () => {
  const dirty = { ...surfaceOf("beta"), diagnostics: ["beta is broken"] };
  const project: FrameworkProject = {
    root: "/tmp",
    superwallDir: "/tmp",
    surfaces: [surfaceOf("alpha"), dirty],
    diagnostics: ["beta is broken"],
  };

  assert.doesNotThrow(() => requireClean(selectSurfaces(project, ["alpha"])));
  assert.throws(() => requireClean(selectSurfaces(project, [])), /beta is broken/);
});

test("resolveProjectDirs takes every directory dev was pointed at", () => {
  assert.deepEqual(resolveProjectDirs([]), [process.cwd()]);
  assert.deepEqual(resolveProjectDirs([""]), [process.cwd()]);
  assert.deepEqual(resolveProjectDirs(["/tmp/one", "/tmp/two"]), ["/tmp/one", "/tmp/two"]);
  assert.deepEqual(resolveProjectDirs(["/tmp/only"]), ["/tmp/only"]);
});

const workspaceOf = (t: TestContext): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-selection-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const app of ["zebra", "alpha"]) {
    fs.mkdirSync(path.join(dir, "apps", app, "superwall"), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, "apps", "bare"));
  fs.writeFileSync(path.join(dir, "apps", "notes.txt"), "");
  return dir;
};

test("a pattern expands to the directories it matches, sorted, without files", (t) => {
  const apps = path.join(workspaceOf(t), "apps");
  assert.deepEqual(resolveProjectDirs([`${apps}/*`]), [
    path.join(apps, "alpha"),
    path.join(apps, "bare"),
    path.join(apps, "zebra"),
  ]);
  assert.deepEqual(resolveProjectDirs([`${apps}/*/superwall`]), [
    path.join(apps, "alpha", "superwall"),
    path.join(apps, "zebra", "superwall"),
  ]);
});

test("a directory named twice, once by a pattern, is served once", (t) => {
  const apps = path.join(workspaceOf(t), "apps");
  const zebra = path.join(apps, "zebra", "superwall");
  assert.deepEqual(resolveProjectDirs([zebra, `${apps}/*/superwall`]), [
    zebra,
    path.join(apps, "alpha", "superwall"),
  ]);
});

test("a pattern that matches nothing expands to no directories", (t) => {
  assert.deepEqual(resolveProjectDirs([`${workspaceOf(t)}/missing/*`]), []);
});

test("punctuation in a folder name is literal, before and after the wildcard", (t) => {
  const dir = workspaceOf(t);
  for (const name of ["work (old)", "a(b", "pipe|x", "br [x]", "!lead"]) {
    const project = path.join(dir, name, "one", "app (x86)");
    fs.mkdirSync(project, { recursive: true });
    assert.deepEqual(resolveProjectDirs([`${dir}/${name}/*/app (x86)`]), [project], name);
  }
});

test("alternatives still expand", (t) => {
  const apps = path.join(workspaceOf(t), "apps");
  const both = [path.join(apps, "alpha", "superwall"), path.join(apps, "zebra", "superwall")];
  assert.deepEqual(resolveProjectDirs([`${apps}/@(alpha|zebra)/super*`]), both);
  assert.deepEqual(resolveProjectDirs([`${apps}/{alpha,zebra}/super*`]), both);
});

test("a trailing ** includes the directory it starts from", (t) => {
  const alpha = path.join(workspaceOf(t), "apps", "alpha");
  const all = [alpha, path.join(alpha, "superwall")];
  assert.deepEqual(resolveProjectDirs([`${alpha}/**`]), all);
  assert.deepEqual(resolveProjectDirs([`${path.dirname(alpha)}/al*/**`]), all);
});

test("a symlinked directory matches, and ** does not walk through it", (t) => {
  const apps = path.join(workspaceOf(t), "apps");
  const link = path.join(apps, "alpha", "loop");
  fs.symlinkSync(apps, link);
  assert.deepEqual(resolveProjectDirs([`${apps}/alpha/lo*`]), [link]);
  assert.deepEqual(resolveProjectDirs([`${apps}/**/superwall`]), [
    path.join(apps, "alpha", "superwall"),
    path.join(apps, "zebra", "superwall"),
  ]);
});

test("a folder that cannot be read is skipped, not fatal", (t) => {
  const apps = path.join(workspaceOf(t), "apps");
  const locked = path.join(apps, "bare");
  fs.chmodSync(locked, 0o000);
  try {
    const readable = [path.join(apps, "alpha", "superwall"), path.join(apps, "zebra", "superwall")];
    assert.deepEqual(resolveProjectDirs([`${apps}/**/superwall`]), readable);
    assert.deepEqual(resolveProjectDirs([`${apps}/*/superwall`]), readable);
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test("a Windows pattern written with backslashes expands", (t) => {
  const apps = path.join(workspaceOf(t), "apps");
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  t.after(() => Object.defineProperty(process, "platform", platform));
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  assert.deepEqual(resolveProjectDirs([`${apps}/*/superwall`.replaceAll("/", "\\")]), [
    path.join(apps, "alpha", "superwall"),
    path.join(apps, "zebra", "superwall"),
  ]);
});

test("resolveProjectDir is the single-project form, defaulting to the current directory", () => {
  assert.equal(resolveProjectDir("/tmp/one"), "/tmp/one");
  assert.equal(resolveProjectDir(undefined), process.cwd());
});

test("selectSurfaces explains an unknown name, and an empty project", () => {
  const project: FrameworkProject = {
    root: "/tmp",
    superwallDir: "/tmp",
    surfaces: [surfaceOf("alpha"), surfaceOf("onboarding", "funnel")],
    diagnostics: [],
  };

  assert.deepEqual(
    selectSurfaces(project, ["onboarding"]).map((surface) => surface.id),
    ["onboarding"],
  );
  assert.deepEqual(selectSurfaces(project, []).length, 2);
  assert.throws(() => selectSurfaces(project, ["nope"]), /this project has: alpha, onboarding/);
  assert.throws(
    () => selectSurfaces({ ...project, surfaces: [] }, []),
    /No paywalls or funnels found/,
  );
  assert.throws(() => selectSurfaces({ ...project, surfaces: [] }, ["nope"]), /expected superwall/);
});

test("storesDiffer flags a product production has under another store, and nothing else", () => {
  const products = [
    { store: "custom" as const, identifier: "stripe_elite1w", reference_name: "stripePrimary" },
    { store: "app-store" as const, identifier: "elite1w", reference_name: "primary" },
  ];

  assert.equal(
    storesDiffer(products, [
      { reference: "stripePrimary", identifier: "stripe_elite1w", store: "app-store" },
    ]),
    true,
  );
  assert.equal(
    storesDiffer(products, [
      { reference: "stripePrimary", identifier: "stripe_elite1w", store: "custom" },
      { reference: "primary", identifier: "elite1w", store: "app-store" },
    ]),
    false,
  );
  assert.equal(
    storesDiffer(products, [
      { reference: "stripePrimary", identifier: "other", store: "app-store" },
      { reference: "primary", identifier: "elite1w" },
    ]),
    false,
    "another product, or no store recorded",
  );
  assert.equal(storesDiffer(products, undefined), false, "never published");
});

test("storesDiffer flags a slot whose billing plan changed since it was pushed", () => {
  const annual = {
    store: "app-store" as const,
    identifier: "pro_annual",
    reference_name: "annual",
  };
  const upFront = { ...annual, billing_plan_type: "UP_FRONT" as const };
  const pushed = (billingPlan?: "monthly" | "upFront") => [
    {
      reference: "annual",
      identifier: "pro_annual",
      store: "app-store",
      ...(billingPlan ? { billingPlan } : {}),
    },
  ];

  assert.equal(storesDiffer([upFront], pushed()), true, "plan added");
  assert.equal(storesDiffer([upFront], pushed("monthly")), true, "plan flipped");
  assert.equal(storesDiffer([annual], pushed("upFront")), true, "plan removed");
  assert.equal(storesDiffer([upFront], pushed("upFront")), false, "same plan");
  assert.equal(storesDiffer([annual], pushed()), false, "no plan either side");
  assert.equal(
    storesDiffer([annual], pushed("upFront"), false),
    false,
    "an older framework reports no plans, so a pushed plan is not a removal",
  );
  assert.equal(
    storesDiffer([{ ...annual, store: "play-store" as const }], pushed("upFront"), false),
    true,
    "a store change still counts without plans",
  );
  assert.equal(
    storesDiffer(
      [upFront],
      [{ reference: "annual", identifier: "pro_annual", billingPlan: "upFront" }],
    ),
    false,
    "no store recorded, same plan",
  );
});

test("needsWork compares against the last pushed snapshot, never the live one", () => {
  const built = "a".repeat(64);
  const other = "b".repeat(64);

  assert.equal(needsWork(built, undefined, undefined), true, "never pushed");
  assert.equal(needsWork(built, other, other), true, "content differs from what was pushed");
  assert.equal(needsWork(built, built, other), false, "already pushed, even though live is older");
  assert.equal(needsWork(built, undefined, built), false, "live implies it was pushed");
  assert.equal(needsWork(built, built, built), false, "pushed and live");
});

const SNAKE =
  "paywalls/pw_reads: IDs must be lowercase kebab-case — rename it to paywalls/pw-reads";
const NO_INDEX = 'funnels/intro: missing app/index.tsx — every funnel starts at "index"';

const mixedProject = (diagnostics: string[]): FrameworkProject => ({
  root: "/tmp",
  superwallDir: "/tmp",
  surfaces: [surfaceOf("alpha")],
  diagnostics,
});

test("skippedDiagnostics keeps only the reasons a directory produced no surface", () => {
  const dirty = { ...surfaceOf("beta"), diagnostics: ["beta is broken"] };
  const project: FrameworkProject = {
    root: "/tmp",
    superwallDir: "/tmp",
    surfaces: [surfaceOf("alpha"), dirty],
    diagnostics: [SNAKE, "beta is broken", NO_INDEX],
  };

  assert.deepEqual(skippedDiagnostics(project), [SNAKE, NO_INDEX]);
  assert.deepEqual(skippedDiagnostics({ ...project, diagnostics: ["beta is broken"] }), []);
});

test("selectSurfaces says why a project with only skipped directories found nothing", () => {
  const project: FrameworkProject = {
    root: "/tmp",
    superwallDir: "/tmp",
    surfaces: [],
    diagnostics: [SNAKE],
  };
  const both: FrameworkProject = { ...project, diagnostics: [SNAKE, NO_INDEX] };

  assert.throws(() => selectSurfaces(project, []), {
    message: `No paywalls or funnels found — ${LAYOUT_HINT}.\n\n1 directory was skipped:\n${SNAKE}`,
  });
  assert.throws(() => selectSurfaces(project, ["pw_reads"]), {
    message: `No paywall or funnel named "pw_reads" — ${LAYOUT_HINT}.\n\n1 directory was skipped:\n${SNAKE}`,
  });
  assert.throws(() => selectSurfaces(both, []), {
    message: `No paywalls or funnels found — ${LAYOUT_HINT}.\n\n2 directories were skipped:\n${SNAKE}\n${NO_INDEX}`,
  });
});

test("selectSurfaces keeps a valid surface and names the skipped one when an --id misses", () => {
  const project = mixedProject([SNAKE]);

  assert.deepEqual(
    selectSurfaces(project, []).map((surface) => surface.id),
    ["alpha"],
  );
  assert.throws(() => selectSurfaces(project, ["pw_reads"]), {
    message: `No paywall or funnel named "pw_reads" — this project has: alpha.\n\n1 directory was skipped:\n${SNAKE}`,
  });
});

test("requireClean refuses a full push that would silently leave a skipped directory out", () => {
  const project = mixedProject([SNAKE]);

  assert.throws(
    () => requireClean(selectSurfaces(project, []), skippedDiagnostics(project)),
    /pw_reads: IDs must be lowercase kebab-case[\s\S]*Publishing is immutable/,
  );
  assert.doesNotThrow(() => requireClean(selectSurfaces(project, ["alpha"])));
});
