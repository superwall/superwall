import type { CommandContext } from "@/program/command";
import { BROWSER_UNAVAILABLE } from "@/core/account/browser";
import { STAFF_EMAIL_DOMAIN } from "@/environment";
import { readStaffMarker, removeStaffCredentials, type StaffMarker } from "./credentials";
import { signInStaff, type StaffLoginOptions } from "./login";

/** The customer login's email suggests a staffer: the CLI offers the staff sign-in. A hint only. */
export const looksLikeStaff = (email: string | undefined): boolean =>
  email?.toLowerCase().endsWith(`@${STAFF_EMAIL_DOMAIN}`) ?? false;

const until = (marker: StaffMarker): string =>
  new Date(marker.expiresAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** `superwall login --staff`, or yes to the offer after a superwall.com login. */
export async function runStaffSignIn(
  ctx: CommandContext,
  openBrowser: StaffLoginOptions["openBrowser"],
  options: Partial<StaffLoginOptions> = {},
): Promise<StaffMarker> {
  const { ui } = ctx;
  const spin = ui.spinner();
  try {
    const marker = await signInStaff({
      ...options,
      openBrowser,
      onOpen: (url, opened) => {
        ui.info(`Approve the staff sign-in in your browser with your passkey\n${url}`);
        if (!opened) ui.warn(BROWSER_UNAVAILABLE);
        spin.start("Waiting for your passkey");
      },
    });
    spin.stop(`Signed in for staff work as \`${marker.email}\`, until ${until(marker)} or 3 hours without use`);
    return marker;
  } catch (error) {
    spin.stop("Staff sign-in failed");
    throw error;
  }
}

export const STAFF_NEXT_STEP =
  "Act in any organization with --org <id>, e.g. `superwall paywalls list --org 2426 --app <app>`.";

export function staffStatus(now = Date.now()): { email: string; expiresAt: number } | null {
  const marker = readStaffMarker(now);
  return marker ? { email: marker.email, expiresAt: marker.expiresAt } : null;
}

export const signOutStaff = (): Promise<boolean> => removeStaffCredentials();
