import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
import type { SuperwallConfig } from "@superwall/runtime";
import type { DiscoveredSurface } from "../discover";
import type { PaywallDefinition } from "./paywall";

export const importDefault = async <T>(file: string | undefined): Promise<T | undefined> => {
  if (!file) return undefined;
  const url = pathToFileURL(file).href;
  try {
    const { mtimeMs } = fs.statSync(file);
    const base = process.versions.bun === undefined ? url : file;
    const mod = (await import(`${base}?mtime=${mtimeMs}`)) as { default?: T };
    return mod.default;
  } catch {
    try {
      const mod = (await import(url)) as { default?: T };
      return mod.default;
    } catch {
      return undefined;
    }
  }
};

export type LoadedSurfaceConfig = {
  definition: PaywallDefinition | undefined;
  config: SuperwallConfig;
};

export const loadSurfaceConfig = async (
  surface: DiscoveredSurface,
  load: <T>(file: string | undefined) => Promise<T | undefined> = importDefault,
): Promise<LoadedSurfaceConfig> => {
  const definition = await load<PaywallDefinition>(surface.configFile);
  return { definition, config: definition ?? {} };
};
