/**
 * Cloudflare Access tokens for the staff hosts, from `cloudflared`: everything staff is behind
 * Access, and the CLI is a machine caller, so it sends `cf-access-token` itself. `cloudflared`
 * keeps the tokens (in ~/.cloudflared); the CLI never stores them. When it has none for a host,
 * `cloudflared access login` signs in through the browser, which on a Mac with an Access session
 * already open closes on its own.
 */
import { spawn } from "node:child_process";
import { runCommand, type Runner } from "./keychain";

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export class CloudflaredMissingError extends Error {
  constructor() {
    super("Staff access needs cloudflared: brew install cloudflared");
    this.name = "CloudflaredMissingError";
  }
}

export interface AccessTokens {
  /** The Access token for `app` (an origin), signing in once when there is none. */
  token(app: string): Promise<string>;
}

const interactiveLogin = (app: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const login = spawn("cloudflared", ["access", "login", app], { stdio: ["ignore", "ignore", "inherit"] });
    login.once("error", () => reject(new CloudflaredMissingError()));
    login.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`cloudflared access login ${app} failed`))));
  });

export function cloudflaredTokens(
  run: Runner = runCommand,
  login: (app: string) => Promise<void> = interactiveLogin,
  onLogin?: (app: string) => void,
): AccessTokens {
  const cached = new Map<string, string>();
  const read = async (app: string): Promise<string | undefined> => {
    let result: Awaited<ReturnType<Runner>>;
    try {
      result = await run("cloudflared", ["access", "token", `-app=${app}`]);
    } catch {
      throw new CloudflaredMissingError();
    }
    const token = result.stdout.trim();
    return result.code === 0 && JWT.test(token) ? token : undefined;
  };
  return {
    async token(app) {
      const known = cached.get(app);
      if (known) return known;
      let token = await read(app);
      if (token === undefined) {
        onLogin?.(app);
        await login(app);
        token = await read(app);
      }
      if (token === undefined) throw new Error(`cloudflared has no Access token for ${app}.`);
      cached.set(app, token);
      return token;
    },
  };
}

let current: AccessTokens | undefined;

export const accessTokens = (): AccessTokens => (current ??= cloudflaredTokens(runCommand, interactiveLogin, (app) =>
  process.stderr.write(`Signing in to Cloudflare Access for ${app}…\n`),
));

/** Tests swap in a fake. */
export function useAccessTokens(next: AccessTokens | undefined): void {
  current = next;
}
