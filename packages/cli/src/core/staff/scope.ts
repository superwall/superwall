/**
 * What every command may touch of the staff code (src/program/lifecycle.ts, src/core/api/client.ts):
 * the errors, the `--org` check and the org's staff CLI origin. Nothing here needs Node, as the MCP
 * tools load in a Worker; ./request.ts, which does, loads only for a staff request.
 */
import { STAFF_ORIGIN_PARENT } from "@/environment";

const ORG = /^[1-9][0-9]{0,15}$/;

export class StaffSignInRequired extends Error {
  constructor(why = "This Mac's CLI isn't signed in for staff work") {
    super(`${why}. Run \`superwall login --staff\`.`);
    this.name = "StaffSignInRequired";
  }
}

export class StaffAccessRefused extends Error {
  constructor(
    readonly code: string,
    detail?: string,
  ) {
    super(`The staff access authority refused: ${code}${detail ? ` (${detail})` : ""}.`);
    this.name = "StaffAccessRefused";
  }
}

export const parseStaffOrg = (value: string): string => {
  if (!ORG.test(value)) throw new Error(`--org takes an organization's id, a number. Got ${value}.`);
  return value;
};

export const staffCliOrigin = (org: string): string => `https://c-${parseStaffOrg(org)}.${STAFF_ORIGIN_PARENT()}`;

export interface StaffScope {
  org: string;
  /** Why, for the grant's reason: the command that asked. */
  reason: string;
}
