import type { CommandContext } from "@/program/command";
import {
  readSession,
  removeSession,
  serializeSession,
  resolveApiHost,
  sessionOrgName,
} from "@/core/account/storage";

// The staff code loads only here: it needs Node, and `whoami` is also an MCP tool in a Worker.
const staffSession = () => import("@/core/staff/session");
const staffStatus = async () => {
  try {
    return (await staffSession()).staffStatus();
  } catch {
    return null; // no staff sign-in where the staff code can't load
  }
};

export async function runWhoami(ctx: CommandContext<"none">): Promise<void> {
  const s = readSession();
  if (!s) {
    if (ctx.json) return ctx.output.data({ authenticated: false });
    ctx.ui.error("You aren't logged in yet. Run `superwall login` to sign in.");
    return;
  }
  const staff = await staffStatus();
  if (ctx.json) return ctx.output.data({ ...serializeSession(s), ...(staff ? { staff } : {}) });
  const credential = s.apiKey
    ? `API key sk_…${s.apiKey.slice(-4)}`
    : s.accessToken
      ? "OAuth session"
      : " - ";
  ctx.ui.list({
    items: [
      {
        label: s.userEmail ?? "Logged in",
        meta: sessionOrgName(s) ? `· ${sessionOrgName(s)}` : undefined,
        children: [
          { label: credential, meta: resolveApiHost(s) },
          ...(staff
            ? [{ label: "Staff sign-in", meta: `until ${new Date(staff.expiresAt * 1000).toISOString().slice(11, 16)} UTC · --org <id>` }]
            : []),
        ],
      },
    ],
  });
}

export async function runLogout(ctx: CommandContext<"none">): Promise<void> {
  const s = readSession();
  if (ctx.json) {
    removeSession();
    await (await staffSession()).signOutStaff();
    return ctx.output.data({
      loggedOut: Boolean(s),
      account: s ? serializeSession(s) : null,
    });
  }
  if (!s) return void ctx.ui.error("You aren't logged in yet.");
  if (ctx.interactive) {
    const ok = await ctx.ui.confirm({
      message: `Log out of Superwall${s.userEmail ? ` (\`${s.userEmail}\`)` : ""}?`,
    });
    if (!ok) return void ctx.ui.outro("Staying logged in.");
  }
  removeSession();
  await (await staffSession()).signOutStaff();
  ctx.ui.success(`Logged out${s.userEmail ? ` (${s.userEmail})` : ""}.`);
}
