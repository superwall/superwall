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
      "build.js": "export const buildSnapshot = async () => ({});\n",
      "preview.js":
        "export const startPreviewServer = async () => ({});\n" +
        "export const buildStudioProject = async (root) => ({ root, surfaces: [] });\n",
    },
  );

  const framework = await resolveFramework(dir);
  assert.deepEqual(await framework.studioProject?.("/x"), { root: "/x", surfaces: [] });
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
      "discover.cjs": 'Object.defineProperty(exports, "__esModule", { value: true });\nexports.discoverProject = (root) => ({ root });\n',
      "build.cjs": 'Object.defineProperty(exports, "__esModule", { value: true });\nexports.buildSnapshot = async () => ({});\n',
      "preview.cjs": 'Object.defineProperty(exports, "__esModule", { value: true });\nexports.startPreviewServer = async () => ({});\n',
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
      exports: { "./discover": "./discover.js", "./build": "./build.js", "./package.json": "./package.json" },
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

test("an esbuild that can't start says the TypeScript loader failed and how to fix it", async () => {
  const dir = failingFramework("The service was stopped: write EPIPE");

  await assert.rejects(resolveFramework(dir), (error: Error) => {
    assert.ok(error instanceof FrameworkLoadError);
    assert.match(error.message, /TypeScript loader \(esbuild, run through tsx\) couldn't start/);
    assert.match(error.message, /The service was stopped: write EPIPE/);
    assert.ok(
      error.message.includes(`delete ${path.join(dir, "node_modules")} and run its install again`),
    );
    assert.ok(
      error.message.includes(
        `node_modules/@esbuild/${process.platform}-${process.arch}/bin/esbuild`,
      ),
    );
    assert.ok(error.message.includes(`Node ${process.version}`));
    assert.match(error.message, /esbuild not found next to the project's tsx/);
    return true;
  });
});

test("the esbuild error names the esbuild the project's tsx loads", async () => {
  const dir = failingFramework("The service was stopped");
  const modules = path.join(dir, "node_modules");
  for (const [name, version] of [
    ["tsx", "4.19.0"],
    ["esbuild", "0.28.2"],
  ] as const) {
    fs.mkdirSync(path.join(modules, name), { recursive: true });
    fs.writeFileSync(path.join(modules, name, "package.json"), JSON.stringify({ name, version }));
  }

  await assert.rejects(resolveFramework(dir), (error: Error) => {
    assert.ok(error instanceof FrameworkLoadError);
    assert.ok(
      error.message.includes(
        `esbuild 0.28.2 at ${path.join(modules, "esbuild")}, binary from @esbuild/${process.platform}-${process.arch}`,
      ),
    );
    return true;
  });
});

test("the esbuild error points at the nested superwall/ project's node_modules", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "superwall-framework-")));
  dirs.push(root);
  const project = path.join(root, "superwall");
  const installed = path.join(project, "node_modules/superwall");
  fs.mkdirSync(installed, { recursive: true });
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "app" }));
  fs.writeFileSync(path.join(installed, "package.json"), JSON.stringify(MODULE_EXPORTS));
  fs.writeFileSync(
    path.join(installed, "discover.js"),
    'throw new Error("The service was stopped");\n',
  );
  fs.writeFileSync(path.join(installed, "build.js"), "export const buildSnapshot = 1;\n");
  fs.writeFileSync(path.join(installed, "preview.js"), "export const startPreviewServer = 1;\n");

  await assert.rejects(resolveFramework(root), (error: Error) => {
    assert.ok(error instanceof FrameworkLoadError);
    assert.ok(error.message.includes(`delete ${path.join(project, "node_modules")} and run`));
    return true;
  });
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
