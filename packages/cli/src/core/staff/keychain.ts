/**
 * The staff credentials live in the macOS login keychain, one generic password item: the DPoP
 * key's private half, the CLI token and the cached grants. Nothing of them is written to a file.
 *
 * The value never goes on a command line (where `ps` would show it): `security -i` reads the
 * command from stdin, and the value is base64, so it needs no quoting.
 */
import { spawn } from "node:child_process";

export const KEYCHAIN_SERVICE = "com.superwall.cli.staff";

export interface Runner {
  (command: string, args: readonly string[], stdin?: string): Promise<{ code: number; stdout: string; stderr: string }>;
}

export const runCommand: Runner = (command, args, stdin) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, [...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.once("error", reject);
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(stdin ?? "");
  });

export interface Keychain {
  read(account: string): Promise<string | undefined>;
  write(account: string, value: string): Promise<void>;
  remove(account: string): Promise<void>;
}

const ACCOUNT = /^[A-Za-z0-9._%+@-]{1,200}$/;

const checkAccount = (account: string): string => {
  if (!ACCOUNT.test(account)) throw new Error(`Not a keychain account name: ${account}`);
  return account;
};

export function macosKeychain(run: Runner = runCommand, platform: NodeJS.Platform = process.platform): Keychain {
  const requireMac = () => {
    if (platform !== "darwin") throw new Error("Staff sign-in keeps its key in the macOS keychain: run it on your Mac.");
  };
  return {
    async read(account) {
      requireMac();
      const found = await run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", checkAccount(account), "-w"]);
      if (found.code !== 0) return undefined;
      const encoded = found.stdout.trim();
      return encoded === "" ? undefined : Buffer.from(encoded, "base64").toString("utf8");
    },
    async write(account, value) {
      requireMac();
      const encoded = Buffer.from(value, "utf8").toString("base64");
      const line = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${checkAccount(account)} -w "${encoded}"\n`;
      const added = await run("security", ["-i"], line);
      if (added.code !== 0 || /error/i.test(added.stderr)) {
        throw new Error(`Couldn't save the staff credentials in the keychain: ${added.stderr.trim() || `exit ${added.code}`}`);
      }
    },
    async remove(account) {
      requireMac();
      await run("security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", checkAccount(account)]);
    },
  };
}

let current: Keychain = macosKeychain();

export const keychain = (): Keychain => current;

/** Tests swap in a fake. */
export function useKeychain(next: Keychain): void {
  current = next;
}
