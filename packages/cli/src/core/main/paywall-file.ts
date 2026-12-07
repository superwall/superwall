import { isRecord, parseJson } from "@/core/json";
import { readInput } from "@/program/host";

/**
 * What `paywalls update --file` sends: the fields `PATCH /v2/paywalls/{id}` takes. The live API
 * reference decides when it loads; this is the list when it can't (offline, or through a proxy
 * that serves only `/v2/`).
 */
export const PAYWALL_UPDATE_FIELDS: readonly string[] = [
  "name",
  "notes",
  "url",
  "presentation_style",
  "products",
  "feature_gating",
  "metadata",
];

/**
 * The rest of what `paywalls get --json` writes: read-only, so a file fetched with it can be
 * edited and sent back as it is. A key in neither list is a mistake, refused rather than dropped.
 */
const PAYWALL_READ_ONLY: ReadonlySet<string> = new Set([
  "id",
  "object",
  "application_id",
  "project_id",
  "application_platform",
  "identifier",
  "paywall_url",
  "status",
  "version",
  "headless",
  "source_template",
  "created_at",
  "updated_at",
  "published_at",
  "archived",
  "preview_url",
  "legacy_editor",
]);

export interface PaywallFile {
  /** The paywall it was fetched from, when it says. */
  id?: string;
  /** Its `updated_at` when it was fetched, to notice a change made since. */
  updatedAt?: string;
  /** The fields it sets that `update` takes. */
  fields: Record<string, unknown>;
}

/** Reads a paywall file: `paywalls get <id> --json` output, edited, or just the fields to set. */
export function readPaywallFile(path: string, updatable: readonly string[]): PaywallFile {
  const text = readInput(path);
  const value = parseJson(text);
  if (!isRecord(value)) {
    throw new Error(`${path} isn't a JSON object. Write one with \`superwall paywalls get <paywall> --json > ${path}\`.`);
  }
  const known = new Set(updatable);
  const unknown = Object.keys(value).filter((key) => !known.has(key) && !PAYWALL_READ_ONLY.has(key));
  if (unknown.length > 0) {
    throw new Error(
      `${path} has ${unknown.map((key) => `"${key}"`).join(", ")}, which a paywall update doesn't take. ` +
        `It takes ${updatable.join(", ")}.`,
    );
  }
  const fields = Object.fromEntries(Object.entries(value).filter(([key]) => known.has(key)));
  const id = value.id === undefined || value.id === null ? undefined : String(value.id);
  const updatedAt = typeof value.updated_at === "string" ? value.updated_at : undefined;
  return { ...(id === undefined ? {} : { id }), ...(updatedAt === undefined ? {} : { updatedAt }), fields };
}

/** Whether a file's value is what the paywall already has: JSON-equal, an absent value as null. */
export function sameValue(current: unknown, wanted: unknown): boolean {
  return canonical(current ?? null) === canonical(wanted ?? null);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isRecord(inner) ? Object.fromEntries(Object.keys(inner).sort().map((key) => [key, inner[key]])) : inner,
  );
}

/** The fields of a file that differ from the paywall, leaving out those a flag sets. */
export function changedFields(
  file: PaywallFile,
  current: Record<string, unknown>,
  overridden: ReadonlySet<string>,
): [string, unknown][] {
  return Object.entries(file.fields).filter(([key, value]) => !overridden.has(key) && !sameValue(current[key], value));
}
