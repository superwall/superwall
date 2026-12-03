import { setTimeout } from "node:timers/promises";
import { ApiError, ApiUnreachableError, type SuperwallApi } from "@/core/api/client";
import { linkSourceCommit, mintSourceAccess } from "@/core/api/resources";
import * as fs from "node:fs";
import * as path from "node:path";
import { formatSharedLock, type SettledSurface } from "@/core/paywalls/project/lock";
import { readSourceBase, writeSourceBase } from "./base";
import {
  assertSupportedGit,
  pushSourceTree,
  selectGit,
  type DirectPushResult,
  type GitInstall,
  type SourceAccess,
} from "./git";
import type { CommitMessageInput } from "./commit";
import { LOCK_FILE } from "./scope";
import type { SourceFile } from "./source";

export interface SourcePushInput {
  api: SuperwallApi;
  superwallDir: string;
  paywallId: string;
  applicationId: string;
  version: number;
  files: readonly SourceFile[];
  framework: string;
  surface: string;
  kind: "paywall" | "funnel";
  snapshotId?: string;
  cli?: string;
  note?: string;
  external?: readonly string[];
  overwrite?: boolean;
}

export class GitRequiredError extends Error {
  constructor() {
    super("superwall publish requires git for the source step — install git");
  }
}

export async function assertGit(
  find: () => Promise<GitInstall | undefined> = selectGit,
): Promise<void> {
  const install = await find();
  if (!install) throw new GitRequiredError();
  assertSupportedGit(install);
}

export function withCurrentLock(
  superwallDir: string,
  files: readonly SourceFile[],
  landing?: SettledSurface,
): SourceFile[] {
  const others = files.filter((file) => file.path !== LOCK_FILE);
  if (!fs.existsSync(path.join(superwallDir, LOCK_FILE))) return others;
  const lock = { path: LOCK_FILE, content: Buffer.from(formatSharedLock(superwallDir, landing)) };
  return [...others, lock].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

async function syncSource(
  input: Pick<SourcePushInput, "api" | "superwallDir" | "paywallId" | "files" | "overwrite">,
  message: CommitMessageInput,
): Promise<{ access: SourceAccess; pushed: DirectPushResult }> {
  const access = await mintSourceAccess(input.api, input.paywallId);
  const landing =
    message.kind === "paywall" || message.kind === "funnel"
      ? { kind: message.kind, id: message.surface, paywallId: input.paywallId }
      : undefined;
  const pushed = await pushSourceTree({
    access,
    base: readSourceBase(input.superwallDir, access.repo),
    overwrite: input.overwrite,
    files: withCurrentLock(input.superwallDir, input.files, landing),
    message,
  });
  if (pushed.syncedTo) writeSourceBase(input.superwallDir, access.repo, pushed.syncedTo);
  return { access, pushed };
}

export async function pushSource(input: SourcePushInput): Promise<DirectPushResult> {
  for (let attempt = 0; ; attempt++) {
    const { access, pushed } = await syncSource(input, {
      kind: input.kind,
      surface: input.surface,
      version: input.version,
      paywallId: input.paywallId,
      applicationId: input.applicationId,
      snapshotSha: input.snapshotId,
      framework: input.framework,
      cli: input.cli,
      note: input.note,
      external: input.external,
    });

    try {
      await linkCommit(input, access, pushed.commitSha);
      return pushed;
    } catch (error) {
      if (attempt === 0 && error instanceof ApiError && error.status === 409) continue;
      throw error;
    }
  }
}

export interface ProjectSourcePushInput {
  api: SuperwallApi;
  superwallDir: string;
  paywallId: string;
  applicationId: string;
  files: readonly SourceFile[];
  framework: string;
  cli?: string;
  note?: string;
  overwrite?: boolean;
}

export async function pushProjectSource(input: ProjectSourcePushInput): Promise<DirectPushResult> {
  const { pushed } = await syncSource(input, {
    kind: "project",
    applicationId: input.applicationId,
    framework: input.framework,
    cli: input.cli,
    note: input.note,
  });
  return pushed;
}

export interface SourceCheckInput {
  api: SuperwallApi;
  superwallDir: string;
  paywallId: string;
  applicationId: string;
  files: readonly SourceFile[];
  framework: string;
  surface: string;
  kind: "paywall" | "funnel";
}

export async function checkSource(input: SourceCheckInput): Promise<void> {
  const access = await mintSourceAccess(input.api, input.paywallId);
  await pushSourceTree({
    access,
    base: readSourceBase(input.superwallDir, access.repo),
    check: true,
    files: withCurrentLock(input.superwallDir, input.files),
    message: {
      kind: input.kind,
      surface: input.surface,
      version: 0,
      paywallId: input.paywallId,
      applicationId: input.applicationId,
      framework: input.framework,
    },
  });
}

const LINK_ATTEMPTS = 2;
const LINK_RETRY_DELAY_MS = 300;

async function linkCommit(input: SourcePushInput, access: SourceAccess, commitSha: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await linkSourceCommit(input.api, input.paywallId, input.version, {
        commitSha,
        tokenId: access.tokenId,
      });
      return;
    } catch (error) {
      if (attempt >= LINK_ATTEMPTS || !isTransient(error)) throw error;
      await setTimeout(LINK_RETRY_DELAY_MS);
    }
  }
}

const isTransient = (error: unknown): boolean =>
  (error instanceof ApiUnreachableError && !error.timedOut) || (error instanceof ApiError && error.status >= 500);
