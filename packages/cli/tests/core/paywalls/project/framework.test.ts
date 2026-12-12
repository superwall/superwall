import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import {
  FrameworkLoadError,
  FrameworkNotFoundError,
  pnpmWorkspaceAbove,
  frameworkVersion,
  resolveFramework,
  resolveFrameworkDir,
} from "@/core/paywalls/project/framework";

const dirs: string[] = [];

function scaffold(pkg: unknown, exports: Record<string, string> = {}): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "superwall-framework-")));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app" }));

  const installed = path.join(dir, "node_modules/superwall");
  fs.mkdirSync(installed, { recursive: true });
  fs.writeFileSync(
    path.join(installed, "package.json"),
    typeof pkg === "string" ? pkg : JSON.stringify(pkg),
  );
  for (const [file, source] of Object.entries(exports)) {
    fs.writeFileSync(path.join(installed, file), source);
  }
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolves the framework the project itself has installed", () => {
  const dir = scaffold({ name: "superwall", version: "1.4.2" });

  assert.equal(resolveFrameworkDir(dir), path.join(dir, "node_modules/superwall"));
  assert.equal(frameworkVersion(dir), "1.4.2");
});

test("a project without superwall says how to install it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-framework-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "package.json"), "{}");

  assert.throws(() => resolveFrameworkDir(dir), FrameworkNotFoundError);
  assert.throws(() => resolveFrameworkDir(dir), /npm i superwall/);
  assert.equal(frameworkVersion(dir), "unknown");
});

test("a pnpm workspace is found above a directory, never in the directory itself", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "superwall-framework-")));
  dirs.push(root);
  const project = path.join(root, "superwall");
  fs.mkdirSync(project);

  assert.equal(pnpmWorkspaceAbove(project), false);
  fs.writeFileSync(path.join(project, "pnpm-workspace.yaml"), "packages: []\n");
  assert.equal(pnpmWorkspaceAbove(project), false);
  fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n");
  assert.equal(pnpmWorkspaceAbove(project), true);
  assert.equal(pnpmWorkspaceAbove(path.join(project, "paywalls", "pro")), true);
});

test("under a pnpm workspace, a missing framework names the install that ignores the workspace", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "superwall-framework-")));
  dirs.push(root);
  const project = path.join(root, "superwall");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "package.json"), "{}");
  const hint = (dir: string): string =>
    `\nA pnpm workspace above ${dir} skips a project it does not list: run \`pnpm install --ignore-workspace\` there.`;

  assert.equal(new FrameworkNotFoundError(root).message.includes("ignore-workspace"), false);
  assert.equal(new FrameworkNotFoundError(project).message.includes("ignore-workspace"), false);
  fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n");
  assert.ok(new FrameworkNotFoundError(root).message.endsWith(hint(project)));
  assert.ok(new FrameworkNotFoundError(project).message.endsWith(hint(project)));
  assert.throws(() => resolveFrameworkDir(root), /pnpm install --ignore-workspace/);
});

test("a version the CLI cannot read never crashes a push", () => {
  assert.equal(frameworkVersion(scaffold("{ not json")), "unknown");
  assert.equal(frameworkVersion(scaffold({ name: "superwall" })), "unknown");
  assert.equal(frameworkVersion(scaffold({ name: "superwall", version: "" })), "unknown");
  assert.equal(frameworkVersion(scaffold({ name: "superwall", version: 3 })), "unknown");
  assert.equal(frameworkVersion(scaffold("null")), "unknown");
});

test("loading a framework whose subpaths are missing names the dependency to update", async () => {
  const dir = scaffold(
    {
      name: "superwall",
      version: "1.0.0",
      type: "module",
      exports: {
        ".": "./index.js",
        "./discover": "./discover.js",
        "./build": "./build.js",
        "./preview": "./preview.js",
        "./package.json": "./package.json",
      },
    },
    {
      "discover.js": "export const discoverProject = () => ({});\n",
      "build.js": "export const nothingUseful = 1;\n",
      "preview.js": "export const startPreviewServer = async () => ({});\n",
    },
  );

  await assert.rejects(
    resolveFramework(dir),
    /does not export buildSnapshot from superwall\/build — update the project's superwall dependency/,
  );
});

test("a framework that loads cleanly exposes the three entry points", async () => {
  const dir = scaffold(
    {
      name: "superwall",
      version: "1.0.0",
      type: "module",
      exports: {
        ".": "./index.js",
        "./discover": "./discover.js",
        "./build": "./build.js",
        "./preview": "./preview.js",
        "./package.json": "./package.json",
      },
    },
    {
      "discover.js": "export const discoverProject = (root) => ({ root, surfaces: [] });\n",
      "build.js": "export const buildSnapshot = async () => ({ bytes: 1 });\n",
      "preview.js": "export const startPreviewServer = async () => ({ ok: true });\n",
    },
  );

  const framework = await resolveFramework(dir);
  assert.equal(typeof framework.discoverProject, "function");
  assert.equal(typeof framework.buildSnapshot, "function");
  assert.equal(typeof framework.startPreviewServer, "function");
  assert.deepEqual(framework.discoverProject("/x"), { root: "/x", surfaces: [] });
  assert.equal(framework.studioProject, undefined);
  assert.equal(framework.loadResources, undefined);
});

test("a framework whose preview builds studio projects exposes that too", async () => {
  const dir = scaffold(
    {
      name: "superwall",
      version: "1.0.0",
      type: "module",
      exports: {
        "./discover": "./discover.js",
        "./build": "./build.js",
        "./preview": "./preview.js",
        "./package.json": "./package.json",
      },
    },
    {
      "discover.js": "export const discoverProject = () => ({});\n",
      "build.js":
        "export const buildSnapshot = async () => ({});\n" +
        "export const loadResources = async () => ({ diagnostics: [\"checked\"] });\n",
      "preview.js":
        "export const startPreviewServer = async () => ({});\n" +
        "export const buildStudioProject = async (root) => ({ root, surfaces: [] });\n",
    },
  );

  const framework = await resolveFramework(dir);
  assert.deepEqual(await framework.studioProject?.("/x"), { root: "/x", surfaces: [] });
  assert.deepEqual(await framework.loadResources?.({ root: "/x", superwallDir: "/x", surfaces: [], diagnostics: [] }), {
    diagnostics: ["checked"],
  });
});

test("a framework built as CommonJS loads the same entry points", async () => {
  const dir = scaffold(
    {
      name: "superwall",
      version: "1.0.0",
      exports: {
        "./discover": "./discover.cjs",
        "./build": "./build.cjs",
        "./preview": "./preview.cjs",
        "./package.json": "./package.json",
      },
    },
    {
      "discover.cjs":
        'Object.defineProperty(exports, "__esModule", { value: true });\nexports.discoverProject = (root) => ({ root });\n',
      "build.cjs":
        'Object.defineProperty(exports, "__esModule", { value: true });\nexports.buildSnapshot = async () => ({});\n',
      "preview.cjs":
        'Object.defineProperty(exports, "__esModule", { value: true });\nexports.startPreviewServer = async () => ({});\n',
    },
  );

  const framework = await resolveFramework(dir);
  assert.deepEqual(framework.discoverProject("/x"), { root: "/x" });
  assert.equal(typeof framework.buildSnapshot, "function");
  assert.equal(framework.studioProject, undefined);
});

test("a framework too old to export an entry point fails on that entry point", async () => {
  const dir = scaffold(
    {
      name: "superwall",
      version: "0.1.0",
      type: "module",
      exports: {
        "./discover": "./discover.js",
        "./build": "./build.js",
        "./package.json": "./package.json",
      },
    },
    {
      "discover.js": "export const discoverProject = () => ({});\n",
      "build.js": "export const buildSnapshot = async () => ({});\n",
    },
  );

  await assert.rejects(resolveFramework(dir), (error: NodeJS.ErrnoException) => {
    assert.equal(error.code, "ERR_PACKAGE_PATH_NOT_EXPORTED");
    assert.match(error.message, /\.\/preview/);
    return true;
  });
});

const MODULE_EXPORTS = {
  name: "superwall",
  version: "1.0.0",
  type: "module",
  exports: {
    "./discover": "./discover.js",
    "./build": "./build.js",
    "./preview": "./preview.js",
    "./package.json": "./package.json",
  },
};

function failingFramework(message: string): string {
  return scaffold(MODULE_EXPORTS, {
    "discover.js": `throw new Error(${JSON.stringify(message)});\n`,
    "build.js": "export const buildSnapshot = async () => ({});\n",
    "preview.js": "export const startPreviewServer = async () => ({});\n",
  });
}

const BINARY = `@esbuild/${process.platform}-${process.arch}`;

function writePackage(at: string, pkg: Record<string, unknown>): void {
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, "package.json"), JSON.stringify(pkg));
}

function installEsbuild(modules: string, version: string, binaryVersion?: string): void {
  writePackage(path.join(modules, "tsx"), { name: "tsx", version: "4.19.0" });
  writePackage(path.join(modules, "esbuild"), { name: "esbuild", version });
  if (binaryVersion !== undefined) {
    writePackage(path.join(modules, BINARY), { name: BINARY, version: binaryVersion });
  }
}

function writeStoppingFramework(installed: string): void {
  writePackage(installed, MODULE_EXPORTS);
  fs.writeFileSync(
    path.join(installed, "discover.js"),
    'throw new Error("The service was stopped");\n',
  );
  fs.writeFileSync(path.join(installed, "build.js"), "export const buildSnapshot = 1;\n");
  fs.writeFileSync(path.join(installed, "preview.js"), "export const startPreviewServer = 1;\n");
}

function tempRoot(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "superwall-framework-")));
  dirs.push(root);
  return root;
}

async function loadError(dir: string): Promise<string> {
  const override = process.env.ESBUILD_BINARY_PATH;
  delete process.env.ESBUILD_BINARY_PATH;
  try {
    let message = "";
    await assert.rejects(resolveFramework(dir), (error: Error) => {
      assert.ok(error instanceof FrameworkLoadError);
      message = error.message;
      return true;
    });
    return message;
  } finally {
    if (override !== undefined) process.env.ESBUILD_BINARY_PATH = override;
  }
}

test("an esbuild that can't start says the TypeScript loader failed and how to fix it", async () => {
  const dir = failingFramework("The service was stopped: write EPIPE");

  const message = await loadError(dir);

  assert.match(message, /TypeScript loader \(esbuild, run through tsx\) couldn't start/);
  assert.match(message, /The service was stopped: write EPIPE/);
  assert.match(message, /The CLI couldn't find the esbuild the project's tsx loads\./);
  assert.ok(
    message.includes(
      `delete ${path.join(dir, "node_modules")} and run the install again in ${dir}`,
    ),
  );
  assert.ok(message.includes(`node_modules/${BINARY}/bin/esbuild`));
  assert.ok(message.endsWith(`Node ${process.version}.`));
  assert.doesNotMatch(message, /line above/);
});

test("an esbuild whose binary matches says the binary was likely stopped from running", async () => {
  const dir = failingFramework("The service was stopped");
  const modules = path.join(dir, "node_modules");
  installEsbuild(modules, "0.28.2", "0.28.2");

  const message = await loadError(dir);

  assert.ok(
    message.includes(
      `esbuild and ${BINARY} are both 0.28.2, so the binary was most likely stopped from running, for example by a sandbox.`,
    ),
  );
  assert.ok(
    message.includes(
      `esbuild 0.28.2 at ${path.join(modules, "esbuild")}, binary from ${BINARY} 0.28.2.`,
    ),
  );
  assert.doesNotMatch(message, /line above/);
});

test("an esbuild whose binary is another version names the mixed install", async () => {
  const dir = failingFramework("The service was stopped");
  installEsbuild(path.join(dir, "node_modules"), "0.28.2", "0.28.1");

  const message = await loadError(dir);

  assert.ok(
    message.includes(
      `esbuild 0.28.2 is installed with ${BINARY} 0.28.1: the two must be the same version.`,
    ),
  );
  assert.doesNotMatch(message, /most likely stopped/);
});

test("an esbuild without its binary package says the binary is missing", async () => {
  const dir = failingFramework("The service was stopped");
  installEsbuild(path.join(dir, "node_modules"), "0.28.2");

  const message = await loadError(dir);

  assert.ok(message.includes(`esbuild 0.28.2 is installed without its binary package, ${BINARY}.`));
  assert.ok(message.includes(`binary from ${BINARY} (not installed).`));
});

test("an ESBUILD_BINARY_PATH override is named as the binary that ran", async () => {
  const dir = failingFramework("The service was stopped");
  const override = process.env.ESBUILD_BINARY_PATH;
  process.env.ESBUILD_BINARY_PATH = "/usr/bin/false";
  try {
    await assert.rejects(resolveFramework(dir), (error: Error) => {
      assert.ok(error instanceof FrameworkLoadError);
      assert.ok(
        error.message.includes(
          "ESBUILD_BINARY_PATH is set, so tsx ran /usr/bin/false instead of the installed esbuild binary",
        ),
      );
      return true;
    });
  } finally {
    if (override === undefined) delete process.env.ESBUILD_BINARY_PATH;
    else process.env.ESBUILD_BINARY_PATH = override;
  }
});

test("the esbuild error points at the nested superwall/ project's node_modules", async () => {
  const root = tempRoot();
  const project = path.join(root, "superwall");
  writePackage(project, { name: "app" });
  writeStoppingFramework(path.join(project, "node_modules/superwall"));

  const message = await loadError(root);

  assert.ok(
    message.includes(
      `delete ${path.join(project, "node_modules")} and run the install again in ${project}`,
    ),
  );
});

test("the esbuild error points at the host root's node_modules when superwall/ has no install", async () => {
  const root = tempRoot();
  writePackage(root, { name: "host" });
  writePackage(path.join(root, "superwall"), { name: "app" });
  writeStoppingFramework(path.join(root, "node_modules/superwall"));

  const message = await loadError(root);

  assert.ok(
    message.includes(
      `delete ${path.join(root, "node_modules")} and run the install again in ${root}`,
    ),
  );
  assert.ok(!message.includes(path.join(root, "superwall", "node_modules")));
});

test("the esbuild error points past a pnpm or bun store to the project's node_modules", async () => {
  for (const store of [".pnpm", ".bun"]) {
    const root = tempRoot();
    writePackage(root, { name: "app" });
    const installed = path.join(
      root,
      "node_modules",
      store,
      "superwall@1.0.0/node_modules/superwall",
    );
    writeStoppingFramework(installed);
    fs.symlinkSync(installed, path.join(root, "node_modules/superwall"), "dir");

    const message = await loadError(root);

    assert.ok(
      message.includes(
        `delete ${path.join(root, "node_modules")} and run the install again in ${root}`,
      ),
      store,
    );
  }
});

test("a framework linked from outside node_modules says to reinstall where it is linked from", async () => {
  const root = tempRoot();
  writePackage(path.join(root, "app"), { name: "app" });
  const linked = path.join(root, "framework");
  writeStoppingFramework(linked);
  fs.mkdirSync(path.join(root, "app/node_modules"));
  fs.symlinkSync(linked, path.join(root, "app/node_modules/superwall"), "dir");

  const message = await loadError(path.join(root, "app"));

  assert.ok(
    message.includes(
      `superwall was loaded from ${linked}, outside any node_modules: reinstall the dependencies of the project that links it.`,
    ),
  );
});

test("any other failure loading the framework is reported as it was", async () => {
  const dir = failingFramework("Cannot find module './missing.js'");

  await assert.rejects(resolveFramework(dir), (error: Error) => {
    assert.ok(!(error instanceof FrameworkLoadError));
    assert.equal(error.message, "Cannot find module './missing.js'");
    return true;
  });
});

test("loading from a project with no framework at all reports it as missing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-framework-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "package.json"), "{}");

  await assert.rejects(resolveFramework(dir), FrameworkNotFoundError);
});

function install(at: string, version = "2.0.0"): void {
  const installed = path.join(at, "node_modules/superwall");
  fs.mkdirSync(installed, { recursive: true });
  fs.writeFileSync(
    path.join(installed, "package.json"),
    JSON.stringify({ name: "superwall", version }),
  );
}

function layout(build: (root: string) => void): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "superwall-layout-")));
  dirs.push(root);
  build(root);
  return root;
}

test("the nested project's install is found from the host root", () => {
  const root = layout((dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "host-app" }));
    const nested = path.join(dir, "superwall");
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(
      path.join(nested, "package.json"),
      JSON.stringify({ name: "host-app-paywalls" }),
    );
    install(nested, "3.1.0");
  });

  assert.equal(resolveFrameworkDir(root), path.join(root, "superwall/node_modules/superwall"));
  assert.equal(frameworkVersion(root), "3.1.0");
});

test("the same install is found from inside the project directory", () => {
  const root = layout((dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "host-app" }));
    const nested = path.join(dir, "superwall");
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(
      path.join(nested, "package.json"),
      JSON.stringify({ name: "host-app-paywalls" }),
    );
    install(nested, "3.1.0");
  });
  const nested = path.join(root, "superwall");

  assert.equal(resolveFrameworkDir(nested), path.join(nested, "node_modules/superwall"));
  assert.equal(frameworkVersion(nested), "3.1.0");
});

test("a legacy host-root install still resolves when nothing is nested", () => {
  const root = layout((dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "host-app" }));
    fs.mkdirSync(path.join(dir, "superwall"), { recursive: true });
    install(dir, "1.9.0");
  });

  assert.equal(resolveFrameworkDir(root), path.join(root, "node_modules/superwall"));
  assert.equal(frameworkVersion(root), "1.9.0");
});

test("a dedicated repo — the project IS the root — resolves its own install", () => {
  const root = layout((dir) => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "paywalls", dependencies: { superwall: "^2.0.0" } }),
    );
    install(dir);
  });

  assert.equal(resolveFrameworkDir(root), path.join(root, "node_modules/superwall"));
});

test("the nested install wins over a host-root one", () => {
  const root = layout((dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "host-app" }));
    install(dir, "1.0.0");
    const nested = path.join(dir, "superwall");
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, "package.json"), JSON.stringify({ name: "paywalls" }));
    install(nested, "4.0.0");
  });

  assert.equal(frameworkVersion(root), "4.0.0");
});

test("a superwall/ directory with no install of its own falls back to the host root", () => {
  const root = layout((dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "host-app" }));
    install(dir, "1.5.0");
    fs.mkdirSync(path.join(dir, "superwall"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "superwall/package.json"),
      JSON.stringify({ name: "paywalls" }),
    );
  });

  assert.equal(frameworkVersion(root), "1.5.0");
});

test("framework.ts imports nothing through the @ alias, since packages/superwall typechecks it directly", () => {
  const source = fs.readFileSync(
    new URL("../../../../src/core/paywalls/project/framework.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /from "@\//);
});
