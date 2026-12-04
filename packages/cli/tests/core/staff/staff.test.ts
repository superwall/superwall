import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { afterEach, test } from "node:test";
import { createSuperwallApi } from "@/core/api/client";
import { readStaffCredentials, readStaffMarker, removeStaffCredentials, writeStaffCredentials } from "@/core/staff/credentials";
import { cloudflaredTokens, type AccessTokens } from "@/core/staff/cloudflared";
import { createDpopProof, decodeClaims, jwkThumbprint, makeStaffKey, type PrivateJwk } from "@/core/staff/dpop";
import { macosKeychain, useKeychain, type Keychain } from "@/core/staff/keychain";
import { listenForCliToken, signInStaff } from "@/core/staff/login";
import { staffFetch, staffGrant, staffPath, StaffAccessRefused, StaffSignInRequired } from "@/core/staff/request";
import { defineCommand, UsageError } from "@/program/command";
import { resolveLine } from "@/program/parse";
import type { Group } from "@/commands/registry";
import { recordingRenderer } from "../../helpers/renderer";

const AUTHORITY = "https://access.superwallstaff.com";
const realFetch = globalThis.fetch;

const memoryKeychain = (): Keychain & { items: Map<string, string> } => {
  const items = new Map<string, string>();
  return {
    items,
    read: async (account) => items.get(account),
    write: async (account, value) => void items.set(account, value),
    remove: async (account) => void items.delete(account),
  };
};

const fakeTokens = (): AccessTokens & { asked: string[] } => {
  const asked: string[] = [];
  return { asked, token: async (app) => (asked.push(app), `access.${Buffer.from(app).toString("base64url")}.sig`) };
};

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const fakeJwt = (claims: object) => `${b64({ alg: "EdDSA", typ: "sw-staff-cli+jwt" })}.${b64(claims)}.c2ln`;

afterEach(async () => {
  globalThis.fetch = realFetch;
  await removeStaffCredentials();
  useKeychain(macosKeychain());
});

const signedIn = async (overrides: { grants?: Record<string, { token: string; expiresAt: number }> } = {}) => {
  const keychain = memoryKeychain();
  useKeychain(keychain);
  const { key, privateJwk } = await makeStaffKey();
  const cliToken = fakeJwt({ email: "brian@superwall.com", exp: Math.floor(Date.now() / 1000) + 3600, cnf: { jkt: key.jkt } });
  await writeStaffCredentials({
    email: "brian@superwall.com",
    authority: AUTHORITY,
    privateJwk,
    cliToken,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    grants: overrides.grants ?? {},
  });
  return { keychain, key, privateJwk, cliToken };
};

const verifyProof = async (proof: string, publicJwk: object) => {
  const [header, payload, signature] = proof.split(".") as [string, string, string];
  const key = await webcrypto.subtle.importKey("jwk", publicJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const ok = await webcrypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    Buffer.from(signature, "base64url"),
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return { ok, header: JSON.parse(Buffer.from(header, "base64url").toString()), claims: decodeClaims(proof) };
};

test("a DPoP proof is ES256 over the method, the URL without its query, and the token's hash", async () => {
  const { key } = await makeStaffKey();
  assert.equal(key.jkt, await jwkThumbprint(key.publicJwk));
  const proof = await createDpopProof({ key, token: "a.b.c", method: "patch", url: "https://c-1.app.superwallstaff.com/v2/paywalls/9?x=1", nowSeconds: 100 });
  const { ok, header, claims } = await verifyProof(proof, key.publicJwk);
  assert.equal(ok, true);
  assert.deepEqual(header, { typ: "dpop+jwt", alg: "ES256", jwk: key.publicJwk });
  assert.equal(claims?.htm, "PATCH");
  assert.equal(claims?.htu, "https://c-1.app.superwallstaff.com/v2/paywalls/9");
  assert.equal(claims?.iat, 100);
  const digest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode("a.b.c"));
  assert.equal(claims?.ath, Buffer.from(digest).toString("base64url"));
});

test("the keychain gets the secret on stdin, never on the command line", async () => {
  const calls: { command: string; args: readonly string[]; stdin?: string }[] = [];
  const chain = macosKeychain(async (command, args, stdin) => {
    calls.push({ command, args, ...(stdin === undefined ? {} : { stdin }) });
    return { code: 0, stdout: Buffer.from('{"a":1}').toString("base64"), stderr: "" };
  }, "darwin");
  await chain.write("staff-sign-in", '{"secret":"s3cr3t"}');
  assert.deepEqual(calls[0]?.args, ["-i"]);
  assert.ok(!calls[0]?.args.join(" ").includes("s3cr3t"));
  assert.match(calls[0]?.stdin ?? "", /^add-generic-password -U -s com\.superwall\.cli\.staff -a staff-sign-in -w "[A-Za-z0-9+/=]+"\n$/);
  assert.equal(await chain.read("staff-sign-in"), '{"a":1}');
  await assert.rejects(macosKeychain(async () => ({ code: 0, stdout: "", stderr: "" }), "linux").read("x"), /macOS keychain/);
});

test("cloudflared signs in once when it has no token for a host, then reuses it", async () => {
  let logins = 0;
  let have = false;
  const tokens = cloudflaredTokens(
    async () => (have ? { code: 0, stdout: "h.p.s\n", stderr: "" } : { code: 1, stdout: "", stderr: "no token" }),
    async () => {
      logins++;
      have = true;
    },
  );
  assert.equal(await tokens.token(AUTHORITY), "h.p.s");
  assert.equal(await tokens.token(AUTHORITY), "h.p.s");
  assert.equal(logins, 1);
});

test("--org on a command without its own --org is taken out as the staff org", () => {
  const plain = defineCommand({
    name: "things list",
    summary: "Things",
    flags: { app: { type: "string", describe: "The app" } },
    examples: [["things list", "List"]],
    auth: "required",
    json: true,
    prompts: false,
    mcp: "read",
    run: () => {},
  });
  const own = defineCommand({
    name: "things push",
    summary: "Push",
    flags: { org: { type: "string", describe: "The organization" } },
    examples: [["things push", "Push"]],
    auth: "required",
    json: true,
    prompts: false,
    mcp: "write",
    run: () => {},
  });
  const groups: Group[] = [{ id: "account", title: "Things", commands: [plain, own] }];
  const a = resolveLine(["things", "list", "--org", "2426", "--app", "7"], groups);
  assert.equal(a.kind, "run");
  if (a.kind === "run") {
    assert.equal(a.input.staffOrg, "2426");
    assert.equal(a.input.flags?.app, "7");
  }
  const b = resolveLine(["things", "list", "--org=77"], groups);
  if (b.kind === "run") assert.equal(b.input.staffOrg, "77");
  const c = resolveLine(["things", "push", "--org", "5"], groups);
  if (c.kind === "run") {
    assert.equal(c.input.staffOrg, undefined);
    assert.equal(c.input.flags?.org, "5");
  }
  assert.throws(() => resolveLine(["things", "list", "--org"], groups), UsageError);
});

test("GET /v2/projects names the staff org; nothing else is touched", () => {
  const scope = { org: "2426", reason: "r" };
  assert.equal(staffPath(scope, "/v2/projects"), "/v2/projects?organization_id=2426");
  assert.equal(staffPath(scope, "/v2/projects?limit=100"), "/v2/projects?limit=100&organization_id=2426");
  assert.equal(staffPath(scope, "/v2/paywalls/9?x=1"), "/v2/paywalls/9?x=1");
});

test("a grant comes from the authority with the CLI token and a proof, and is cached until it expires", async () => {
  const { key, cliToken } = await signedIn();
  const tokens = fakeTokens();
  const seen: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return Response.json({ grant: "grant.for.2426", expiresAt: Math.floor(Date.now() / 1000) + 3600 }, { status: 201 });
  }) as typeof fetch;
  const first = await staffGrant({ org: "2426", reason: "staff CLI: superwall paywalls list" }, { tokens, fetch: fetcher });
  assert.equal(first.token, "grant.for.2426");
  const second = await staffGrant({ org: "2426", reason: "again" }, { tokens, fetch: fetcher });
  assert.equal(second.token, "grant.for.2426");
  assert.equal(seen.length, 1);
  const [call] = seen;
  assert.equal(call?.url, `${AUTHORITY}/cli/grants`);
  const headers = call?.init.headers as Record<string, string>;
  assert.equal(headers.origin, AUTHORITY);
  assert.equal(headers.authorization, `DPoP ${cliToken}`);
  assert.equal(headers["cf-access-token"], `access.${Buffer.from(AUTHORITY).toString("base64url")}.sig`);
  const proof = await verifyProof(headers.dpop as string, key.publicJwk);
  assert.equal(proof.ok, true);
  assert.equal(proof.claims?.htu, `${AUTHORITY}/cli/grants`);
  assert.deepEqual(JSON.parse(call?.init.body as string), { org: 2426, reason: "staff CLI: superwall paywalls list" });
  const stored = await readStaffCredentials();
  assert.equal(stored?.credentials.grants["2426"]?.token, "grant.for.2426");
});

test("an ended sign-in is forgotten and asks for a new one; other refusals say why", async () => {
  await signedIn();
  const refuse = (error: string, status = 401) =>
    (async () => Response.json({ error, detail: "run `superwall login --staff`" }, { status })) as unknown as typeof fetch;
  await assert.rejects(staffGrant({ org: "1", reason: "r" }, { tokens: fakeTokens(), fetch: refuse("cli_session_ended") }), StaffSignInRequired);
  assert.equal(readStaffMarker(), undefined);
  await signedIn();
  await assert.rejects(
    staffGrant({ org: "1", reason: "r" }, { tokens: fakeTokens(), fetch: refuse("orgs_write_required", 403) }),
    (error: unknown) => error instanceof StaffAccessRefused && error.code === "orgs_write_required",
  );
  assert.ok(readStaffMarker());
});

test("a staff request goes to c-<org> with Access, grant and proof, and never the API key", async () => {
  const { key } = await signedIn({ grants: { "2426": { token: "g.r.t", expiresAt: Math.floor(Date.now() / 1000) + 3600 } } });
  const tokens = fakeTokens();
  const seen: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => (seen.push({ url, init }), Response.json({ ok: true }))) as typeof fetch;
  await staffFetch(
    { org: "2426", reason: "r" },
    "/v2/paywalls/9",
    { method: "PATCH", headers: { authorization: "Bearer sk_customer", "content-type": "application/json" }, body: "{}" },
    { tokens, fetch: fetcher },
  );
  const [call] = seen;
  assert.equal(call?.url, "https://c-2426.app.superwallstaff.com/v2/paywalls/9");
  const headers = call?.init.headers as Record<string, string>;
  assert.equal(headers.authorization, undefined);
  assert.equal(headers["x-superwall-staff-grant"], "g.r.t");
  assert.deepEqual(tokens.asked, ["https://c-2426.app.superwallstaff.com"]);
  const proof = await verifyProof(headers.dpop as string, key.publicJwk);
  assert.equal(proof.ok, true);
  assert.equal(proof.claims?.htm, "PATCH");
});

test("the API client sends an --org command's calls as staff", async () => {
  await signedIn({ grants: { "77": { token: "g.r.t", expiresAt: Math.floor(Date.now() / 1000) + 3600 } } });
  const { useAccessTokens } = await import("@/core/staff/cloudflared");
  useAccessTokens(fakeTokens());
  const urls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    urls.push(url);
    assert.equal((init.headers as Record<string, string>).authorization, undefined);
    return Response.json({ data: [] });
  }) as typeof fetch;
  try {
    const api = createSuperwallApi({ host: "https://api.superwall.com", createdAt: "", apiKey: "sk_x" }).asStaff?.({ org: "77", reason: "r" });
    assert.equal(api?.host, "https://c-77.app.superwallstaff.com");
    assert.equal(api?.org.id, "77");
    await api?.get("/v2/projects");
    assert.deepEqual(urls, ["https://c-77.app.superwallstaff.com/v2/projects?organization_id=77"]);
  } finally {
    useAccessTokens(undefined);
  }
});

test("the loopback listener takes only its own page's post, for its own state", async () => {
  const listener = await listenForCliToken("state-0123456789abcdef");
  const base = `http://127.0.0.1:${listener.port}/staff-login`;
  try {
    const page = await realFetch(base);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /location\.hash/);
    const post = (body: object, origin = `http://127.0.0.1:${listener.port}`) =>
      realFetch(base, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post({ cli_token: "a.b.c", state: "state-0123456789abcdef" }, "https://evil.example")).status, 403);
    assert.equal((await post({ cli_token: "a.b.c", state: "state-wrong-0123456789" })).status, 403);
    assert.equal((await post({ cli_token: "a.b.c", state: "state-0123456789abcdef" })).status, 200);
    assert.equal(await listener.token, "a.b.c");
  } finally {
    listener.close();
  }
});

test("signing in keeps the key and token in the keychain, and only a marker in the state dir", async () => {
  const keychain = memoryKeychain();
  useKeychain(keychain);
  const tokens = fakeTokens();
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const marker = await signInStaff({
    authority: AUTHORITY,
    tokens,
    timeoutMs: 10_000,
    openBrowser: async (url) => {
      const opened = new URL(url);
      assert.equal(opened.origin + opened.pathname, `${AUTHORITY}/cli/login`);
      const jkt = opened.searchParams.get("jkt") as string;
      const port = opened.searchParams.get("port") as string;
      // What the authority's page does: back to the listener with the token in the fragment.
      await realFetch(`http://127.0.0.1:${port}/staff-login`, {
        method: "POST",
        headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
        body: JSON.stringify({
          cli_token: fakeJwt({ email: "brian@superwall.com", exp, cnf: { jkt } }),
          state: opened.searchParams.get("state"),
        }),
      });
      return true;
    },
  });
  assert.deepEqual(marker, { email: "brian@superwall.com", authority: AUTHORITY, expiresAt: exp });
  assert.deepEqual(tokens.asked, [AUTHORITY]);
  const stored = JSON.parse(keychain.items.get("staff-sign-in") as string) as { privateJwk: PrivateJwk; cliToken: string };
  assert.equal(typeof stored.privateJwk.d, "string");
  assert.deepEqual(readStaffMarker(), marker);
  assert.ok(!JSON.stringify(readStaffMarker()).includes(stored.privateJwk.d));
});

test("a sign-in for another key is refused", async () => {
  useKeychain(memoryKeychain());
  await assert.rejects(
    signInStaff({
      authority: AUTHORITY,
      tokens: fakeTokens(),
      timeoutMs: 10_000,
      openBrowser: async (url) => {
        const opened = new URL(url);
        const port = opened.searchParams.get("port") as string;
        await realFetch(`http://127.0.0.1:${port}/staff-login`, {
          method: "POST",
          headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
          body: JSON.stringify({
            cli_token: fakeJwt({ email: "x@superwall.com", exp: 9_999_999_999, cnf: { jkt: "someone-else" } }),
            state: opened.searchParams.get("state"),
          }),
        });
        return true;
      },
    }),
    /isn't a staff sign-in for this CLI's key/,
  );
  assert.equal(readStaffMarker(), undefined);
});

test("--org without a staff sign-in is no flag, except for a superwall.com login, which is told to sign in", async () => {
  const command = defineCommand({
    name: "probe",
    summary: "A probe",
    examples: [["probe", "Probe"]],
    auth: "required",
    json: true,
    prompts: false,
    mcp: "read",
    run: () => {},
  });
  const run = async (email?: string) => {
    let text = "";
    await command.execute(
      { staffOrg: "5", json: true },
      {
        renderer: () => recordingRenderer(),
        waitForPaint: false,
        api: () => createSuperwallApi({ host: "https://api.superwall.com", createdAt: "", ...(email ? { userEmail: email } : {}) }),
        stdout: { write: (value: string | Uint8Array) => ((text += String(value)), true) },
      },
    );
    process.exitCode = undefined;
    return JSON.parse(text) as { error: { code: string } };
  };
  assert.equal((await run("someone@example.com")).error.code, "invalid_arguments");
  assert.equal((await run("brian@superwall.com")).error.code, "staff_sign_in_required");
});
