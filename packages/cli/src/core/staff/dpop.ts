/**
 * The staff CLI's key and its DPoP proofs (RFC 9449), as the api verifies them (paywall-next
 * `packages/api/src/v2/authn/staffGrant/StaffGrant.ts`) and as the staff access authority does for
 * `POST /cli/grants` (superwall/staff `apps/staff-access-authority/src/cli-session.ts`):
 *
 * - the key: P-256. Its private half lives only in the macOS keychain (./keychain.ts);
 * - `jkt`: the RFC 7638 thumbprint, SHA-256 over `{"crv","kty","x","y"}` in that order;
 * - a proof per request: header `{ typ: "dpop+jwt", alg: "ES256", jwk }`, claims
 *   `{ jti, htm, htu, iat, ath }`, `htu` the URL without query or fragment, `ath` the SHA-256 of
 *   the token it is sent with, signed with ES256 (WebCrypto's r || s, as JWS takes it).
 */
import { webcrypto } from "node:crypto";

const subtle = webcrypto.subtle;

export interface PublicJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

export interface PrivateJwk extends PublicJwk {
  d: string;
}

export interface StaffKey {
  privateKey: webcrypto.CryptoKey;
  publicJwk: PublicJwk;
  /** What grants and the CLI token name in `cnf.jkt`. */
  jkt: string;
}

export const base64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

const base64UrlText = (text: string): string => Buffer.from(text, "utf8").toString("base64url");

export const sha256Base64Url = async (text: string): Promise<string> =>
  base64Url(new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(text))));

export const randomBase64Url = (bytes: number): string => base64Url(webcrypto.getRandomValues(new Uint8Array(bytes)));

export const jwkThumbprint = (jwk: PublicJwk): Promise<string> =>
  sha256Base64Url(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }));

/** A new key, with its private half as a JWK to keep in the keychain. */
export async function makeStaffKey(): Promise<{ key: StaffKey; privateJwk: PrivateJwk }> {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const exported = await subtle.exportKey("jwk", pair.privateKey);
  if (typeof exported.x !== "string" || typeof exported.y !== "string" || typeof exported.d !== "string") {
    throw new Error("The new key has no coordinates.");
  }
  const privateJwk: PrivateJwk = { kty: "EC", crv: "P-256", x: exported.x, y: exported.y, d: exported.d };
  return { key: await importStaffKey(privateJwk), privateJwk };
}

/** The key back from the keychain, non-extractable from here on. */
export async function importStaffKey(jwk: PrivateJwk): Promise<StaffKey> {
  const privateKey = await subtle.importKey("jwk", { ...jwk, ext: false }, { name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
  ]);
  const publicJwk: PublicJwk = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
  return { privateKey, publicJwk, jkt: await jwkThumbprint(publicJwk) };
}

/** The URL a proof names: origin and path, never the query or fragment. */
export const dpopTarget = (url: string): string => {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
};

export async function createDpopProof(input: {
  key: StaffKey;
  /** The token the proof travels with: its SHA-256 is `ath`. */
  token: string;
  method: string;
  url: string;
  nowSeconds: number;
}): Promise<string> {
  const header = { typ: "dpop+jwt", alg: "ES256", jwk: input.key.publicJwk };
  const claims = {
    jti: randomBase64Url(16),
    htm: input.method.toUpperCase(),
    htu: dpopTarget(input.url),
    iat: input.nowSeconds,
    ath: await sha256Base64Url(input.token),
  };
  const signingInput = `${base64UrlText(JSON.stringify(header))}.${base64UrlText(JSON.stringify(claims))}`;
  const signature = await subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    input.key.privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64Url(new Uint8Array(signature))}`;
}

/** A compact JWS's claims, unverified: the CLI reads its own tokens, the servers verify them. */
export function decodeClaims(token: string): Record<string, unknown> | undefined {
  const part = token.split(".")[1];
  if (part === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
