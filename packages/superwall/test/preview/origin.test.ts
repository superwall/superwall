import { afterEach, describe, expect, it } from "vitest";
import {
  REREAD_AFTER_MS,
  createOriginSafeAreaReader,
  fetchDocument,
  parseOriginSafeArea,
} from "../../src/preview/origin";
import { BACKGROUND_STYLE, servedDocument } from "./served";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("parseOriginSafeArea", () => {
  it("reads each editor Duo safe area mode with the page background", () => {
    for (const [served, mode] of [
      ["IGNORE", "ignore"],
      ["FILL", "fill"],
      ["BLACK", "black"],
      ["MANUAL", "manual"],
    ] as const) {
      expect(parseOriginSafeArea(servedDocument({ safeArea: served }, BACKGROUND_STYLE))).toEqual({
        status: "read",
        mode,
        background: { light: "#0d0f12", dark: "#000000" },
      });
    }
  });

  it("reads a paywall with no setting as read with no mode", () => {
    expect(
      parseOriginSafeArea(servedDocument({}, "<style>html { background-color: #ffffff }</style>")),
    ).toEqual({ status: "read", background: { light: "#ffffff" } });
    for (const safeArea of ["SIDEWAYS", "constructor"]) {
      expect(parseOriginSafeArea(servedDocument({ safeArea }))).toEqual({ status: "read" });
    }
  });

  it("calls a document it can't read unreadable, never no setting", () => {
    expect(parseOriginSafeArea("<html></html>")).toMatchObject({ status: "unreadable" });
    expect(
      parseOriginSafeArea('<script id="vike_pageContext" type="application/json">{nope</script>'),
    ).toMatchObject({ status: "unreadable" });
    expect(
      parseOriginSafeArea('<script id="vike_pageContext" type="application/json">{}</script>'),
    ).toMatchObject({ status: "unreadable" });
    expect(parseOriginSafeArea(servedDocument(undefined))).toMatchObject({
      status: "unreadable",
    });
  });

  it("stops looking for the store below a nesting depth the served page never reaches", () => {
    let context: Record<string, unknown> = { store: {}, schema: {} };
    for (let depth = 0; depth < 10; depth += 1) context = { next: context };
    expect(
      parseOriginSafeArea(
        `<script id="vike_pageContext" type="application/json">${JSON.stringify(context)}</script>`,
      ),
    ).toEqual({ status: "unreadable", reason: "the served paywall document has no store" });
  });
});

describe("createOriginSafeAreaReader", () => {
  it("fetches each URL once within the reread window after a successful read", async () => {
    const fetched: string[] = [];
    const read = createOriginSafeAreaReader((url) => {
      fetched.push(url);
      return Promise.resolve(servedDocument({ safeArea: "FILL" }));
    });
    expect(await read("https://runtime.example/doc/a")).toEqual({ status: "read", mode: "fill" });
    expect(await read("https://runtime.example/doc/a")).toEqual({ status: "read", mode: "fill" });
    expect(fetched).toEqual(["https://runtime.example/doc/a"]);
  });

  it("serves a cached setting at once, then picks up a dashboard change after the reread window", async () => {
    let served = "FILL";
    let attempts = 0;
    let clock = 0;
    const read = createOriginSafeAreaReader(
      () => {
        attempts += 1;
        return Promise.resolve(servedDocument({ safeArea: served }));
      },
      () => clock,
    );
    const url = "https://runtime.example/doc/f";
    expect(await read(url)).toEqual({ status: "read", mode: "fill" });
    served = "BLACK";
    clock = REREAD_AFTER_MS - 1;
    expect(await read(url)).toEqual({ status: "read", mode: "fill" });
    expect(attempts).toBe(1);
    clock = REREAD_AFTER_MS;
    expect(await read(url)).toEqual({ status: "read", mode: "fill" });
    await settle();
    expect(await read(url)).toEqual({ status: "read", mode: "black" });
    expect(attempts).toBe(2);
  });

  it("keeps the last read setting when a reread fails, and tries again a window later", async () => {
    let attempts = 0;
    let clock = 0;
    const read = createOriginSafeAreaReader(
      () => {
        attempts += 1;
        if (attempts === 2) return Promise.reject(new Error("offline"));
        return Promise.resolve(servedDocument({ safeArea: attempts === 1 ? "FILL" : "IGNORE" }));
      },
      () => clock,
    );
    const url = "https://runtime.example/doc/g";
    expect(await read(url)).toEqual({ status: "read", mode: "fill" });
    clock = REREAD_AFTER_MS;
    expect(await read(url)).toEqual({ status: "read", mode: "fill" });
    await settle();
    expect(await read(url)).toEqual({ status: "read", mode: "fill" });
    expect(attempts).toBe(2);
    clock = 2 * REREAD_AFTER_MS;
    expect(await read(url)).toEqual({ status: "read", mode: "fill" });
    await settle();
    expect(await read(url)).toEqual({ status: "read", mode: "ignore" });
    expect(attempts).toBe(3);
  });

  it("keeps a failed read for the retry window, then fetches again", async () => {
    let attempts = 0;
    let clock = 1_000;
    const read = createOriginSafeAreaReader(
      () => {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error("HTTP 503"))
          : Promise.resolve(servedDocument({ safeArea: "BLACK" }));
      },
      () => clock,
    );
    const unreadable = {
      status: "unreadable",
      reason: "couldn’t fetch https://runtime.example/doc/b: HTTP 503",
    };
    expect(await read("https://runtime.example/doc/b")).toEqual(unreadable);
    clock += REREAD_AFTER_MS - 1;
    expect(await read("https://runtime.example/doc/b")).toEqual(unreadable);
    expect(attempts).toBe(1);
    clock += 1;
    expect(await read("https://runtime.example/doc/b")).toEqual({ status: "read", mode: "black" });
    expect(attempts).toBe(2);
  });

  it("shares one fetch between reads that overlap", async () => {
    let attempts = 0;
    let release: ((html: string) => void) | undefined;
    const read = createOriginSafeAreaReader(() => {
      attempts += 1;
      return new Promise<string>((resolve) => {
        release = resolve;
      });
    });
    const first = read("https://runtime.example/doc/e");
    const second = read("https://runtime.example/doc/e");
    release?.(servedDocument({ safeArea: "FILL" }));
    expect(await first).toEqual({ status: "read", mode: "fill" });
    expect(await second).toEqual({ status: "read", mode: "fill" });
    expect(attempts).toBe(1);
  });

  it("names a rejection that isn't an Error", async () => {
    const read = createOriginSafeAreaReader(() => Promise.reject("offline"));
    expect(await read("https://runtime.example/doc/c")).toEqual({
      status: "unreadable",
      reason: "couldn’t fetch https://runtime.example/doc/c: offline",
    });
  });

  it("reads an unparsable document again once the retry window passes", async () => {
    let attempts = 0;
    let clock = 0;
    const read = createOriginSafeAreaReader(
      () => {
        attempts += 1;
        return Promise.resolve(attempts === 1 ? "<html></html>" : servedDocument({}));
      },
      () => clock,
    );
    expect(await read("https://runtime.example/doc/d")).toMatchObject({ status: "unreadable" });
    clock = REREAD_AFTER_MS;
    expect(await read("https://runtime.example/doc/d")).toEqual({ status: "read" });
  });
});

describe("fetchDocument", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("returns the body of a good response and throws on an error status", async () => {
    globalThis.fetch = ((url: string) =>
      Promise.resolve(
        url.endsWith("/ok")
          ? new Response("<html>ok</html>", { status: 200 })
          : new Response("gone", { status: 404 }),
      )) as typeof fetch;
    expect(await fetchDocument("https://runtime.example/ok")).toBe("<html>ok</html>");
    await expect(fetchDocument("https://runtime.example/missing")).rejects.toThrow("HTTP 404");
  });
});
