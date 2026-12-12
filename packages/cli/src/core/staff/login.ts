/**
 * `superwall login --staff`: signs this Mac's CLI in for staff work, once per daily session.
 *
 * 1. `cloudflared` gets this Mac an Access token for the authority (the browser closes on its own
 *    when an Access session is already open).
 * 2. A new P-256 key; a listener on 127.0.0.1; the browser opens the authority's
 *    `/cli/login?jkt=…&state=…&port=…`. There: Access (trusted Macs only), then one passkey.
 * 3. The authority sends the browser back to `http://127.0.0.1:<port>/staff-login#cli_token=…&state=…`.
 *    The page served there posts the fragment to the listener, which keeps it only for this run's
 *    `state` and key. The key and token go to the keychain.
 *
 * After that, a command with `--org <id>` gets that organization's write grant from the authority
 * with no prompt (./request.ts).
 */
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { STAFF_AUTHORITY } from "@/environment";
import { accessTokens, type AccessTokens } from "./cloudflared";
import { writeStaffCredentials, type StaffMarker } from "./credentials";
import { decodeClaims, makeStaffKey, randomBase64Url } from "./dpop";

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_BODY = 16_384;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export interface StaffLoginOptions {
  authority?: string;
  openBrowser: (url: string) => Promise<boolean>;
  /** Called with the URL once the browser is (or isn't) open. */
  onOpen?: (url: string, opened: boolean) => void;
  tokens?: AccessTokens;
  timeoutMs?: number;
}

const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>Superwall CLI</title>
<p id="status">Finishing the staff sign-in…</p>
<script>
const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, "", location.pathname);
fetch("/staff-login", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ cli_token: params.get("cli_token"), state: params.get("state") }),
}).then(async (response) => {
  const body = await response.json().catch(() => ({}));
  document.getElementById("status").textContent = response.ok
    ? "The Superwall CLI is signed in for staff work. Close this tab and go back to your terminal."
    : "The Superwall CLI refused this sign-in: " + (body.error || response.status);
});
</script>`;

const sameText = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

const readBody = (request: IncomingMessage): Promise<string | undefined> =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        resolve(undefined);
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });

/** The loopback listener: one page, one POST, for this run's `state` only. */
export function listenForCliToken(state: string): Promise<{ port: number; token: Promise<string>; close: () => void }> {
  let deliver: (token: string) => void = () => {};
  const token = new Promise<string>((resolve) => (deliver = resolve));
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const port = (server.address() as AddressInfo).port;
    const send = (status: number, body: string, type = "application/json") => {
      response.writeHead(status, {
        "content-type": type,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        ...(type.startsWith("text/html")
          ? { "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'" }
          : {}),
      });
      response.end(body);
    };
    // DNS rebinding: a page on a name that resolves here still says its own name.
    if (request.headers.host !== `127.0.0.1:${port}`) return send(421, JSON.stringify({ error: "wrong_host" }));
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (path !== "/staff-login") return send(404, JSON.stringify({ error: "not_found" }));
    if (request.method === "GET") return send(200, PAGE, "text/html; charset=utf-8");
    if (request.method !== "POST") return send(405, JSON.stringify({ error: "method_not_allowed" }));
    if (request.headers.origin !== `http://127.0.0.1:${port}`) return send(403, JSON.stringify({ error: "origin_refused" }));
    if (!/^application\/json\b/.test(request.headers["content-type"] ?? "")) {
      return send(415, JSON.stringify({ error: "json_required" }));
    }
    void readBody(request).then((text) => {
      let body: { cli_token?: unknown; state?: unknown } = {};
      try {
        body = JSON.parse(text ?? "") as typeof body;
      } catch {
        return send(400, JSON.stringify({ error: "invalid_json" }));
      }
      if (typeof body.state !== "string" || !sameText(body.state, state)) {
        return send(403, JSON.stringify({ error: "state_mismatch" }));
      }
      if (typeof body.cli_token !== "string" || !JWT.test(body.cli_token)) {
        return send(400, JSON.stringify({ error: "token_missing" }));
      }
      send(200, JSON.stringify({ ok: true }));
      deliver(body.cli_token);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ port, token, close: () => server.close() });
    });
  });
}

export async function signInStaff(options: StaffLoginOptions): Promise<StaffMarker> {
  const authority = options.authority ?? STAFF_AUTHORITY();
  const tokens = options.tokens ?? accessTokens();
  // Through Access first: the grants this sign-in is for need this host's token too.
  await tokens.token(authority);
  const { key, privateJwk } = await makeStaffKey();
  const state = randomBase64Url(24);
  const listener = await listenForCliToken(state);
  try {
    const url = `${authority}/cli/login?${new URLSearchParams({ jkt: key.jkt, state, port: String(listener.port) })}`;
    // Not inside `onOpen?.(…)`: with no onOpen, its arguments would never run.
    const opened = await options.openBrowser(url);
    options.onOpen?.(url, opened);
    const cliToken = await Promise.race([
      listener.token,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("The staff sign-in timed out. Run `superwall login --staff` again.")), options.timeoutMs ?? SIGN_IN_TIMEOUT_MS).unref(),
      ),
    ]);
    const claims = decodeClaims(cliToken);
    const cnf = claims?.cnf as { jkt?: unknown } | undefined;
    if (!claims || cnf?.jkt !== key.jkt || typeof claims.exp !== "number" || typeof claims.email !== "string") {
      throw new Error("The authority's answer isn't a staff sign-in for this CLI's key.");
    }
    await writeStaffCredentials({
      email: claims.email,
      authority,
      privateJwk,
      cliToken,
      expiresAt: claims.exp,
      grants: {},
    });
    return { email: claims.email, authority, expiresAt: claims.exp };
  } finally {
    listener.close();
  }
}
