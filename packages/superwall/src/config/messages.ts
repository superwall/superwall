import type { SuperwallMessages } from "@superwall/runtime";
import type { DiscoveredSurface, Project } from "../discover";
import type { PaywallDefinition } from "./paywall";

const leafPaths = (messages: SuperwallMessages, prefix: readonly string[] = []): string[][] =>
  Object.entries(messages).flatMap(([key, value]) => {
    const path = [...prefix, ...key.split(".")];
    return typeof value === "object" ? leafPaths(value, path) : [path];
  });

const withoutPath = (
  messages: SuperwallMessages,
  segments: readonly string[],
): SuperwallMessages => {
  const result: Record<string, string | SuperwallMessages> = { ...messages };
  for (let end = segments.length; end > 0; end -= 1) {
    const key = segments.slice(0, end).join(".");
    if (!Object.hasOwn(result, key)) continue;
    const value = result[key]!;
    if (end === segments.length) delete result[key];
    else if (typeof value === "object") result[key] = withoutPath(value, segments.slice(end));
  }
  return result;
};

export const mergeMessages = (
  base: SuperwallMessages | undefined,
  overlay: SuperwallMessages | undefined,
): SuperwallMessages => {
  const cleared = leafPaths(overlay ?? {}).reduce(withoutPath, base ?? {});
  const merged: Record<string, string | SuperwallMessages> = { ...cleared };
  for (const [key, value] of Object.entries(overlay ?? {})) {
    const existing = merged[key];
    merged[key] =
      typeof value === "object" && typeof existing === "object"
        ? mergeMessages(existing, value)
        : value;
  }
  return merged;
};

export const localesOf = (
  project: Pick<Project, "sharedMessages">,
  surface: Pick<DiscoveredSurface, "messages">,
  definition: PaywallDefinition | undefined,
): string[] => {
  const locales = new Set<string>();
  for (const entry of [...project.sharedMessages, ...surface.messages]) locales.add(entry.locale);
  for (const locale of Object.keys(definition?.localization?.messages ?? {})) locales.add(locale);
  return [...locales].toSorted();
};
