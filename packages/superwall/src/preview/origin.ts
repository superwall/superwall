export type DuoSafeAreaMode = "ignore" | "fill" | "black" | "manual";

export type OriginBackground = { light: string; dark?: string };

export type OriginSafeArea =
  | { status: "read"; mode?: DuoSafeAreaMode; background?: OriginBackground }
  | { status: "unreadable"; reason: string };

export type FetchText = (url: string) => Promise<string>;

const MODES: Record<string, DuoSafeAreaMode> = {
  IGNORE: "ignore",
  FILL: "fill",
  BLACK: "black",
  MANUAL: "manual",
};

const DOCUMENT_SCRIPT =
  /<script id="vike_pageContext" type="application\/json">([\s\S]*?)<\/script>/;

const FETCH_TIMEOUT_MS = 5000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const findStore = (value: unknown, depth = 0): Record<string, unknown> | undefined => {
  if (depth > 8 || !isRecord(value)) return undefined;
  if (isRecord(value.store) && isRecord(value.schema)) return value.store;
  for (const entry of Object.values(value)) {
    const found = findStore(entry, depth + 1);
    if (found) return found;
  }
  return undefined;
};

const hex = (value: string): string =>
  value.length === 9 && value.toLowerCase().endsWith("ff") ? value.slice(0, 7) : value;

const backgroundOf = (html: string): OriginBackground | undefined => {
  const light = /html\s*\{\s*background-color:\s*(#[0-9a-fA-F]{6,8})/.exec(html)?.[1];
  if (!light) return undefined;
  const dark = /html\.dark\s*\{\s*background-color:\s*(#[0-9a-fA-F]{6,8})/.exec(html)?.[1];
  return dark && dark !== light ? { light: hex(light), dark: hex(dark) } : { light: hex(light) };
};

export const parseOriginSafeArea = (html: string): OriginSafeArea => {
  const json = DOCUMENT_SCRIPT.exec(html)?.[1];
  if (json === undefined) {
    return { status: "unreadable", reason: "the served page has no paywall document" };
  }
  let context: unknown;
  try {
    context = JSON.parse(json);
  } catch {
    return { status: "unreadable", reason: "the served paywall document is not valid JSON" };
  }
  const store = findStore(context);
  if (!store) return { status: "unreadable", reason: "the served paywall document has no store" };
  const paywall = Object.values(store).find(
    (record) => isRecord(record) && record.typeName === "paywall",
  );
  if (!isRecord(paywall)) {
    return { status: "unreadable", reason: "the served paywall document has no paywall record" };
  }
  const mode = typeof paywall.safeArea === "string" ? MODES[paywall.safeArea] : undefined;
  const background = backgroundOf(html);
  return {
    status: "read",
    ...(mode === undefined ? {} : { mode }),
    ...(background === undefined ? {} : { background }),
  };
};

export const fetchDocument: FetchText = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
};

export const createOriginSafeAreaReader = (fetchText: FetchText = fetchDocument) => {
  const read = new Map<string, OriginSafeArea>();
  return async (url: string): Promise<OriginSafeArea> => {
    const cached = read.get(url);
    if (cached) return cached;
    let html: string;
    try {
      html = await fetchText(url);
    } catch (error) {
      return {
        status: "unreadable",
        reason: `couldn’t fetch ${url}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const parsed = parseOriginSafeArea(html);
    if (parsed.status === "read") read.set(url, parsed);
    return parsed;
  };
};

export type OriginSafeAreaReader = ReturnType<typeof createOriginSafeAreaReader>;
