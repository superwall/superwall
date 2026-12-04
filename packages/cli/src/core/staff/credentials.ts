/**
 * What a staff sign-in leaves on this Mac: secrets in the keychain (./keychain.ts), and a marker
 * with nothing secret in it (`staff.json`: who, until when) so `whoami` and `--org` can tell
 * whether there is a sign-in without asking the keychain.
 */
import { readJson, state } from "@/core/state/store";
import { formatJson } from "@/program/output";
import { importStaffKey, type PrivateJwk, type StaffKey } from "./dpop";
import { keychain } from "./keychain";

const ACCOUNT = "staff-sign-in";
const MARKER = "staff.json";

export interface StaffGrant {
  token: string;
  /** Unix seconds. */
  expiresAt: number;
}

export interface StaffCredentials {
  email: string;
  /** The authority it signed in with. */
  authority: string;
  privateJwk: PrivateJwk;
  /** `sw-staff-cli+jwt`: good for `POST /cli/grants` with a proof from this key. */
  cliToken: string;
  /** Unix seconds: the daily session's hard cap. It can end sooner (idle, ended by hand). */
  expiresAt: number;
  /** Write grants by organization id, until they expire. */
  grants: Record<string, StaffGrant>;
}

export interface StaffMarker {
  email: string;
  authority: string;
  expiresAt: number;
}

export function readStaffMarker(now = Date.now()): StaffMarker | undefined {
  const marker = readJson<StaffMarker>(state(), MARKER);
  if (!marker || typeof marker.expiresAt !== "number" || marker.expiresAt * 1000 <= now) return undefined;
  return marker;
}

export async function readStaffCredentials(now = Date.now()): Promise<{ credentials: StaffCredentials; key: StaffKey } | undefined> {
  if (!readStaffMarker(now)) return undefined;
  const text = await keychain().read(ACCOUNT);
  if (text === undefined) return undefined;
  let credentials: StaffCredentials;
  try {
    credentials = JSON.parse(text) as StaffCredentials;
  } catch {
    return undefined;
  }
  if (credentials.expiresAt * 1000 <= now) return undefined;
  return { credentials, key: await importStaffKey(credentials.privateJwk) };
}

export async function writeStaffCredentials(credentials: StaffCredentials): Promise<void> {
  await keychain().write(ACCOUNT, JSON.stringify(credentials));
  const marker: StaffMarker = { email: credentials.email, authority: credentials.authority, expiresAt: credentials.expiresAt };
  state().write(MARKER, `${formatJson(marker)}\n`);
}

/** Forgets the sign-in: the keychain item and the marker. */
export async function removeStaffCredentials(): Promise<boolean> {
  const had = readJson<StaffMarker>(state(), MARKER) !== undefined;
  state().remove(MARKER);
  await keychain()
    .remove(ACCOUNT)
    .catch(() => {});
  return had;
}
