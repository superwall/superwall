// @vitest-environment node
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type ViteDevServer } from "vite";
import { PROJECT_CHANGE_DEBOUNCE_MS, startPreviewServer } from "../../src/preview/server";

vi.mock("vite", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vite")>();
  return { ...actual, createServer: vi.fn(actual.createServer) };
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "..", "build", "fixture");
const CHECKOUT = path.join(HERE, "..", "..", "src", "checkout", "index.tsx");
const PACKAGE = path.join(HERE, "..", "..");

const settle = () => new Promise((resolve) => setTimeout(resolve, PROJECT_CHANGE_DEBOUNCE_MS * 3));

describe("the dev server's JSX runtime", () => {
  let server: ViteDevServer;

  beforeAll(async () => {
    server = await startPreviewServer(FIXTURE, { port: 0, host: "127.0.0.1" });
  }, 60_000);

  afterAll(async () => {
    await server?.waitForRequestsIdle();
    await server?.close();
  }, 60_000);

  it("pins the automatic runtime instead of leaving it to the React plugin", () => {
    expect(vi.mocked(createServer).mock.calls[0]?.[0]?.esbuild).toEqual({
      jsx: "automatic",
      jsxImportSource: "react",
    });
  });

  it("pre-bundles Stripe's React bindings with the React the page uses", () => {
    expect(vi.mocked(createServer).mock.calls[0]?.[0]?.optimizeDeps?.include).toEqual(
      expect.arrayContaining([
        "react",
        "react-dom",
        "superwall > @stripe/react-stripe-js",
        "superwall > @stripe/stripe-js/pure",
      ]),
    );
  });

  it("serves the framework's checkout without bare React.createElement", async () => {
    const served = await server.transformRequest(CHECKOUT);

    expect(served?.code).toBeDefined();
    expect(served?.code).not.toMatch(/\bReact\.createElement\b/);
  }, 60_000);
});

describe("the dev server in a folder whose path contains a colon", () => {
  let server: ViteDevServer;
  let scratch: string;
  let project: string;
  let origin: string;
  const changes: string[] = [];

  beforeAll(async () => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-colon-"));
    project = path.join(scratch, ":Documents:Paywalls", "proj");
    fs.cpSync(FIXTURE, project, { recursive: true });
    const modules = path.join(project, "node_modules");
    fs.mkdirSync(modules);
    for (const name of ["react", "react-dom"]) {
      fs.symlinkSync(path.join(PACKAGE, "node_modules", name), path.join(modules, name), "dir");
    }
    fs.symlinkSync(PACKAGE, path.join(modules, "superwall"), "dir");
    server = await startPreviewServer(project, {
      port: 0,
      host: "127.0.0.1",
      onProjectChange: (root) => {
        changes.push(root);
      },
    });
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("no address");
    origin = `http://127.0.0.1:${address.port}`;
  }, 60_000);

  afterAll(async () => {
    await server?.waitForRequestsIdle();
    await server?.close();
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }, 60_000);

  const get = async (url: string) => {
    const response = await fetch(origin + url);
    return { status: response.status, body: await response.text() };
  };

  it("serves no project path with a colon to Vite", () => {
    const config = server.config;
    expect(config.root).not.toContain(":");
    expect(config.server.fs.allow.filter((dir) => dir.includes(":"))).toEqual([]);
  });

  it("serves a surface config and its stylesheet", async () => {
    expect((await get("/paywalls/demo/config.ts")).status).toBe(200);
    const css = await get("/paywalls/demo/styles.css");
    expect(css.status).toBe(200);
    expect(css.body).toContain("background-image");
  }, 60_000);

  it("serves every route module the project module imports", async () => {
    const surfaces = await get("/@id/__x00__virtual:superwall/project");
    expect(surfaces.status).toBe(200);
    const routes = [...surfaces.body.matchAll(/import\("([^"]+)"\)/g)].map((match) => match[1]!);
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.filter((route) => route.includes(":"))).toEqual([]);
    for (const route of routes) {
      const served = await get(route);
      expect({ route, status: served.status }).toEqual({ route, status: 200 });
    }
  }, 120_000);

  it("serves the preview mount and the framework it imports", async () => {
    const page = await get("/preview/paywall/basic");
    expect(page.status).toBe(200);
    const entry = /"(\/@fs\/[^"]*mount\.tsx)"/.exec(page.body)?.[1];
    expect(entry).toBeDefined();
    expect((await get(entry!)).status).toBe(200);
  }, 120_000);

  it("sees edits to the project and invalidates the served module", async () => {
    const config = path.join(project, "superwall", "paywalls", "demo", "config.ts");
    await get("/paywalls/demo/config.ts");
    const served = path.join(server.config.root, "paywalls", "demo", "config.ts");
    expect(server.moduleGraph.getModulesByFile(served)?.size).toBe(1);

    const changed = new Promise<string>((resolve) => {
      server.watcher.on("change", (file) => {
        if (file.endsWith("config.ts")) resolve(file);
      });
    });
    fs.appendFileSync(config, "\n");

    expect(await changed).toBe(served);
  }, 60_000);

  it("reports a config.ts edit under the project path it was given", async () => {
    const config = path.join(project, "superwall", "paywalls", "demo", "config.ts");
    changes.length = 0;
    fs.appendFileSync(config, "\n");

    await vi.waitFor(() => expect(changes).toEqual([project]), { timeout: 10_000 });
  }, 60_000);
});

describe("the dev server's project change hook", () => {
  let server: ViteDevServer;
  const changes: string[] = [];
  const superwallDir = path.join(FIXTURE, "superwall");
  const emit = (event: "add" | "unlink" | "addDir" | "change", file: string) =>
    server.watcher.emit(event, path.join(superwallDir, file));

  beforeAll(async () => {
    server = await startPreviewServer(FIXTURE, {
      port: 0,
      host: "127.0.0.1",
      onProjectChange: (root) => {
        changes.push(root);
      },
    });
  }, 60_000);

  afterAll(async () => {
    await server?.close();
  }, 60_000);

  it("fires once for a burst of config.ts edits", async () => {
    changes.length = 0;
    emit("change", "paywalls/demo/config.ts");
    emit("change", "paywalls/demo/config.ts");
    emit("change", "paywalls/drawer/config.ts");
    await settle();

    expect(changes).toEqual([path.resolve(FIXTURE)]);
  });

  it("fires when a page or a surface is added or removed", async () => {
    for (const [event, file] of [
      ["add", "paywalls/demo/app/plans.tsx"],
      ["unlink", "paywalls/demo/app/plans.tsx"],
      ["addDir", "funnels/welcome"],
    ] as const) {
      changes.length = 0;
      emit(event, file);
      await settle();

      expect({ event, file, changes }).toEqual({ event, file, changes: [path.resolve(FIXTURE)] });
    }
  });

  it("leaves component, page and shared edits to HMR", async () => {
    changes.length = 0;
    emit("change", "paywalls/demo/app/index.tsx");
    emit("change", "paywalls/drawer/components/sheet.tsx");
    emit("change", "messages/en.ts");
    emit("add", "messages/fr.ts");
    await settle();

    expect(changes).toEqual([]);
  });

  it("logs a failing hook instead of crashing the server", async () => {
    const failing = await startPreviewServer(FIXTURE, {
      port: 0,
      host: "127.0.0.1",
      onProjectChange: () => {
        throw new Error("boom");
      },
    });
    const logged = vi.spyOn(failing.config.logger, "error").mockImplementation(() => {});
    try {
      failing.watcher.emit("change", path.join(superwallDir, "paywalls/demo/config.ts"));
      await settle();

      expect(logged).toHaveBeenCalledWith(expect.stringContaining("boom"));
    } finally {
      await failing.close();
    }
  }, 60_000);
});

const studioJson = async (options: Parameters<typeof startPreviewServer>[1], route: string) => {
  const server = await startPreviewServer(FIXTURE, options);
  try {
    const address = server.httpServer?.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const body = await new Promise<string>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port, path: route, agent: false }, (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (text += chunk));
          res.on("end", () => resolve(text));
          res.on("error", reject);
        })
        .on("error", reject);
    });
    return JSON.parse(body) as Record<string, unknown>;
  } finally {
    await server.close();
  }
};

describe("the dev server with projects that each install superwall", () => {
  let server: ViteDevServer;
  let scratch: string;
  let second: string;

  const project = (name: string, framework: string) => {
    const root = path.join(scratch, name);
    fs.cpSync(FIXTURE, root, { recursive: true });
    const modules = path.join(root, "node_modules");
    fs.mkdirSync(modules);
    for (const dependency of ["react", "react-dom"]) {
      fs.symlinkSync(
        path.join(PACKAGE, "node_modules", dependency),
        path.join(modules, dependency),
        "dir",
      );
    }
    fs.symlinkSync(framework, path.join(modules, "superwall"), "dir");
    return root;
  };

  beforeAll(async () => {
    scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "superwall-copies-")));
    const copy = path.join(scratch, "copy");
    fs.mkdirSync(path.join(copy, "src", "hooks"), { recursive: true });
    fs.writeFileSync(
      path.join(copy, "package.json"),
      JSON.stringify({
        name: "superwall",
        type: "module",
        exports: { ".": "./src/index.ts", "./hooks": "./src/hooks/index.ts" },
      }),
    );
    fs.writeFileSync(path.join(copy, "src", "index.ts"), "export {};\n");
    fs.writeFileSync(path.join(copy, "src", "hooks", "index.ts"), "export {};\n");
    const first = project("first", PACKAGE);
    second = project("second", copy);
    server = await startPreviewServer([first, second], { port: 0, host: "127.0.0.1" });
  }, 60_000);

  afterAll(async () => {
    await server?.waitForRequestsIdle();
    await server?.close();
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }, 60_000);

  it.each(["superwall", "superwall/hooks"])(
    "resolves %s from the second project to the framework the preview mounts",
    async (specifier) => {
      const importer = path.join(second, "superwall", "paywalls", "demo", "app", "index.tsx");
      const resolved = await server.pluginContainer.resolveId(specifier, importer);

      expect(resolved?.id.startsWith(fs.realpathSync(PACKAGE) + path.sep)).toBe(true);
    },
  );
});

describe("the studio's project.json", () => {
  const UPDATE = {
    current: "2.5.2",
    latest: "3.0.0",
    kind: "major",
    command: "cd superwall && pnpm add superwall@latest",
    notes: "https://github.com/superwall/superwall/releases/tag/v3.0.0",
  } as const;
  const studio = (update?: () => typeof UPDATE | undefined) => ({
    run: async () => ({ ok: false as const, error: "unused" }),
    status: async () => ({}),
    ...(update === undefined ? {} : { update }),
  });

  const projectJson = (options: Parameters<typeof startPreviewServer>[1]) =>
    studioJson(options, "/__studio/project.json");

  it("carries the update the CLI resolved", async () => {
    const payload = await projectJson({ port: 0, host: "127.0.0.1", studio: studio(() => UPDATE) });

    expect(payload.update).toEqual(UPDATE);
  }, 60_000);

  it("leaves update out when the CLI has none or doesn't offer one", async () => {
    const none = await projectJson({ port: 0, host: "127.0.0.1", studio: studio(() => undefined) });
    const older = await projectJson({ port: 0, host: "127.0.0.1", studio: studio() });
    const bare = await projectJson({ port: 0, host: "127.0.0.1" });

    expect(none).not.toHaveProperty("update");
    expect(older).not.toHaveProperty("update");
    expect(bare).not.toHaveProperty("update");
  }, 60_000);
});

describe("the studio's samples route", () => {
  const studio = () => {
    const calls: unknown[][] = [];
    return {
      calls,
      run: async () => ({ ok: false as const, error: "unused" }),
      status: async () => ({}),
      samples: async (...args: unknown[]) => {
        calls.push(args);
        return { products: { pro_annual: { price: "$59.99" } } };
      },
    };
  };

  it("passes the open surface and the device platform to the CLI", async () => {
    const cli = studio();
    const payload = await studioJson(
      { port: 0, host: "127.0.0.1", studio: cli },
      "/__studio/samples/paywall/demo?platform=android",
    );

    expect(payload).toEqual({ products: { pro_annual: { price: "$59.99" } } });
    expect(cli.calls).toHaveLength(1);
    expect(cli.calls[0]?.[0]).toMatchObject({ kind: "paywall", id: "demo" });
    expect(cli.calls[0]?.[1]).toBe("android");
  }, 60_000);

  it("answers nothing for a surface the project doesn't have", async () => {
    const cli = studio();
    const payload = await studioJson(
      { port: 0, host: "127.0.0.1", studio: cli },
      "/__studio/samples/paywall/missing",
    );

    expect(payload).toEqual({});
    expect(cli.calls).toEqual([]);
  }, 60_000);
});

describe("the device manifest on a git branch with a sandbox", () => {
  let scratch: string;
  let project: string;

  const manifestPaywalls = async (): Promise<Record<string, string | undefined>> => {
    const server = await startPreviewServer(project, { port: 0, host: "127.0.0.1" });
    try {
      const address = server.httpServer?.address();
      if (!address || typeof address === "string") throw new Error("no address");
      const response = await fetch(`http://127.0.0.1:${address.port}/device/manifest.json`);
      const body = (await response.json()) as { surfaces: { id: string; paywallId?: string }[] };
      return Object.fromEntries(body.surfaces.map((surface) => [surface.id, surface.paywallId]));
    } finally {
      await server.close();
    }
  };

  const checkout = (branch: string) =>
    execFileSync("git", ["checkout", "--quiet", "-B", branch], { cwd: project, stdio: "ignore" });

  beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "superwall-sandbox-"));
    project = path.join(scratch, "proj");
    fs.cpSync(FIXTURE, project, { recursive: true });
    const modules = path.join(project, "node_modules");
    fs.mkdirSync(modules);
    for (const name of ["react", "react-dom"]) {
      fs.symlinkSync(path.join(PACKAGE, "node_modules", name), path.join(modules, name), "dir");
    }
    fs.symlinkSync(PACKAGE, path.join(modules, "superwall"), "dir");
    fs.writeFileSync(
      path.join(project, "superwall", "superwall.lock"),
      JSON.stringify({
        version: 1,
        apps: { ios: "100" },
        paywalls: { demo: { ios: { paywallId: "1" } }, basic: { ios: { paywallId: "2" } } },
        funnels: {},
        sandboxes: {
          "feat/pricing": {
            id: "sbx_1",
            projectId: "900",
            apps: { ios: "200" },
            keys: { ios: "pk_sandbox" },
            paywalls: { demo: { ios: { paywallId: "11" } } },
            funnels: {},
          },
        },
      }),
    );
    execFileSync("git", ["init", "--quiet", "--initial-branch", "main"], { cwd: project });
  });

  afterAll(() => {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  });

  it("maps each surface to the sandbox's paywall, and leaves one the sandbox lacks unbound", async () => {
    checkout("feat/pricing");
    const paywalls = await manifestPaywalls();
    expect(paywalls.demo).toBe("11");
    expect(paywalls.basic).toBeUndefined();
  }, 60_000);

  it("maps to production's paywalls on a branch with no sandbox", async () => {
    checkout("main");
    const paywalls = await manifestPaywalls();
    expect(paywalls.demo).toBe("1");
    expect(paywalls.basic).toBe("2");
  }, 60_000);
});
