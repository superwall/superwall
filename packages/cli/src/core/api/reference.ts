import { cache, readJson } from "@/core/state/store";
import { API_HOST } from "@/environment";

const REFRESH_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_DEPTH = 3;
const SEARCH_HITS = 40;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

export interface DocField {
  name: string;
  type: string;
  required: boolean;
  description?: string;
  example?: unknown;
  fields?: DocField[];
  variants?: DocVariant[];
}

export interface DocVariant {
  tag: string;
  description?: string;
  fields?: DocField[];
}

export interface DocOperation {
  method: string;
  path: string;
  group: string;
  summary: string;
  description?: string;
  scope?: string;
  params: (DocField & { in: string })[];
  body?: DocField[];
  returns: string[];
}

export const API_INDEX_FORMAT = 2;

export interface ApiDocsIndex {
  version: string;
  fetchedAt: number;
  format?: number;
  operations: DocOperation[];
}

const specUrl = (): string => `${API_HOST()}/openapi.json`;

export const API_CACHE_FILE = "api-reference.json";

type Schema = Record<string, any>;
type Refs = Record<string, Schema>;

interface Resolved {
  schema: Schema | undefined;
  seen: ReadonlySet<string>;
  cycle?: string;
}

function resolve(schema: Schema | undefined, refs: Refs, seen: ReadonlySet<string>): Resolved {
  if (typeof schema?.$ref !== "string") return { schema, seen };
  const name = schema.$ref.slice(schema.$ref.lastIndexOf("/") + 1);
  if (seen.has(name)) return { schema: undefined, seen, cycle: name };
  const siblings = Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$ref"));
  return resolve({ ...refs[name], ...siblings }, refs, new Set([...seen, name]));
}

function typeParts(raw: Schema | undefined, refs: Refs, from: ReadonlySet<string> = new Set()): string[] {
  const { schema, seen, cycle } = resolve(raw, refs, from);
  if (cycle) return [cycle];
  if (!schema) return ["any"];
  const options: Schema[] | undefined = schema.anyOf ?? schema.oneOf;
  if (options) return [...new Set(options.flatMap((option) => typeParts(option, refs, seen)))];
  if (schema.enum) return schema.enum.map((value: unknown) => JSON.stringify(value));
  if (schema.const !== undefined) return [JSON.stringify(schema.const)];
  if (schema.type === "array") return [`${typeParts(schema.items, refs, seen).join(" | ")}[]`];
  if (Array.isArray(schema.type)) return schema.type;
  return [schema.type ?? (schema.properties ? "object" : "any")];
}

const typeOf = (schema: Schema | undefined, refs: Refs): string => typeParts(schema, refs).join(" | ");

function objectsOf(raw: Schema | undefined, refs: Refs, from: ReadonlySet<string> = new Set()): Schema[] {
  const { schema, seen } = resolve(raw, refs, from);
  if (!schema) return [];
  if (schema.properties) return [schema];
  if (schema.type === "array") return objectsOf(schema.items, refs, seen);
  return (schema.anyOf ?? schema.oneOf ?? []).flatMap((option: Schema) => objectsOf(option, refs, seen));
}

function exampleOf(raw: Schema | undefined, refs: Refs, from: ReadonlySet<string> = new Set()): unknown {
  const { schema, seen } = resolve(raw, refs, from);
  if (!schema) return undefined;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  if (schema.example !== undefined) return schema.example;
  for (const option of schema.anyOf ?? schema.oneOf ?? []) {
    const example = exampleOf(option, refs, seen);
    if (example !== undefined) return example;
  }
  return undefined;
}

function mergedType(schemas: Schema[], refs: Refs): string {
  return [...new Set(schemas.flatMap((schema) => typeParts(schema, refs)))].join(" | ");
}

function optionsOf(raw: Schema | undefined, refs: Refs, from: ReadonlySet<string> = new Set()): Schema[] {
  const { schema, seen } = resolve(raw, refs, from);
  if (!schema) return [];
  const options: Schema[] | undefined = schema.anyOf ?? schema.oneOf;
  if (options) return options.flatMap((option) => optionsOf(option, refs, seen)).map((option) => withShared(schema, option));
  if (schema.type === "array") return optionsOf(schema.items, refs, seen);
  return [schema];
}

function withShared(parent: Schema, option: Schema): Schema {
  if (!parent.properties || option.type === "null") return option;
  return {
    ...option,
    properties: { ...parent.properties, ...option.properties },
    required: [...new Set([...(parent.required ?? []), ...(option.required ?? [])])],
  };
}

function tagOf(option: Schema, refs: Refs): unknown {
  const type = resolve(option.properties?.type, refs, new Set()).schema;
  if (type?.const !== undefined) return type.const;
  return Array.isArray(type?.enum) && type.enum.length === 1 ? type.enum[0] : undefined;
}

function variantsOf(schemas: Schema[], refs: Refs, depth: number): DocVariant[] | undefined {
  const options = schemas.flatMap((schema) => optionsOf(schema, refs)).filter((option) => option.type !== "null");
  if (options.length < 2 || options.some((option) => tagOf(option, refs) === undefined)) return undefined;
  return options.map((option) => {
    const { type: _tag, ...properties } = option.properties;
    const fields = fieldsOf({ ...option, properties }, refs, depth);
    return {
      tag: JSON.stringify(tagOf(option, refs)),
      ...(option.description ? { description: oneLine(option.description) } : {}),
      ...(fields?.length ? { fields } : {}),
    };
  });
}

function fieldsOf(schema: Schema | undefined, refs: Refs, depth = 0): DocField[] | undefined {
  const objects = objectsOf(schema, refs);
  if (!objects.length || depth >= MAX_DEPTH) return undefined;
  const branches = new Map<string, Schema[]>();
  for (const object of objects)
    for (const [name, field] of Object.entries<Schema>(object.properties))
      branches.set(name, [...(branches.get(name) ?? []), field]);
  return [...branches].map(([name, schemas]) => {
    const nested = fieldsOf(schemas.length === 1 ? schemas[0] : { anyOf: schemas }, refs, depth + 1);
    const description = schemas.map((field) => resolve(field, refs, new Set()).schema?.description).find(Boolean);
    const example = schemas.map((field) => exampleOf(field, refs)).find((value) => value !== undefined);
    const variants = variantsOf(schemas, refs, depth + 1);
    return {
      name,
      type: mergedType(schemas, refs),
      required: objects.every((object) => (object.required ?? []).includes(name)),
      ...(description ? { description: oneLine(description) } : {}),
      ...(example !== undefined ? { example } : {}),
      ...(nested ? { fields: nested } : {}),
      ...(variants ? { variants } : {}),
    };
  });
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

export function deriveApiIndex(spec: Schema): ApiDocsIndex {
  const refs: Refs = spec.components?.schemas ?? {};
  const operations: DocOperation[] = [];
  for (const [path, item] of Object.entries(spec.paths ?? {}) as [string, Schema][]) {
    if (path.includes("/internal")) continue;
    for (const method of ["get", "post", "put", "patch", "delete"]) {
      const op: Schema | undefined = item[method];
      if (!op) continue;
      const description = op.description ? oneLine(op.description) : undefined;
      const responses = Object.entries<Schema>(op.responses ?? {});
      const success = responses.find(([code]) => code.startsWith("2"))?.[1];
      const returned = objectsOf(success?.content?.["application/json"]?.schema, refs);
      const scope = description?.match(/Requires ([a-z_]+:[a-z]+) scope/)?.[1];
      operations.push({
        method: method.toUpperCase(),
        path,
        group: (op.tags?.[0] ?? "Other").replace(/ V\d+$/, ""),
        summary: op.summary ?? op.operationId ?? path,
        ...(description ? { description } : {}),
        ...(scope ? { scope } : {}),
        params: (op.parameters ?? []).map((param: Schema) => {
          return {
            name: param.name,
            in: param.in,
            type: typeOf(param.schema, refs),
            required: Boolean(param.required),
            ...(param.description ? { description: oneLine(param.description) } : {}),
          };
        }),
        ...(op.requestBody
          ? { body: fieldsOf(op.requestBody.content?.["application/json"]?.schema, refs) ?? [] }
          : {}),
        returns: [...new Set(returned.flatMap((object) => Object.keys(object.properties)))],
      });
    }
  }
  return { version: String(spec.info?.version ?? "?"), fetchedAt: Date.now(), format: API_INDEX_FORMAT, operations };
}

const DOWNLOAD_TIMEOUT_MS = 10_000;

export async function downloadApiIndex(timeoutMs = DOWNLOAD_TIMEOUT_MS): Promise<ApiDocsIndex> {
  let res: Response;
  try {
    res = await fetch(specUrl(), { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
    throw new Error(`The Superwall API reference at ${specUrl()} didn't answer within ${timeoutMs / 1000}s.`, {
      cause: error,
    });
  }
  if (!res.ok) throw new Error(`Couldn't fetch the Superwall API reference (HTTP ${res.status}).`);
  return deriveApiIndex((await res.json()) as Schema);
}

function readCached(): ApiDocsIndex | undefined {
  return readJson<ApiDocsIndex>(cache(), API_CACHE_FILE);
}

function writeCached(index: ApiDocsIndex): void {
  cache().write(API_CACHE_FILE, JSON.stringify(index));
}

let inFlight: Promise<ApiDocsIndex> | undefined;

export async function resolveApiIndex(
  opts: { refresh?: boolean; fetchIndex?: () => Promise<ApiDocsIndex> } = {},
): Promise<ApiDocsIndex> {
  const cached = readCached();
  if (cached && !opts.refresh && cached.format === API_INDEX_FORMAT && Date.now() - cached.fetchedAt < REFRESH_TTL_MS) return cached;
  inFlight ??= (opts.fetchIndex ?? downloadApiIndex)().finally(() => {
    inFlight = undefined;
  });
  try {
    const fresh = await inFlight;
    writeCached(fresh);
    return fresh;
  } catch (error) {
    if (cached) return cached;
    throw error;
  }
}

const ALIASES: Record<string, string[]> = {
  experiment: ["variant", "audience"],
  "a/b": ["variant"],
  ab: ["variant"],
  test: ["variant"],
  split: ["weights", "variant"],
  traffic: ["weights", "percentage"],
  rule: ["audience", "filter"],
  segment: ["audience"],
  placement: ["placement"],
  trigger: ["placement"],
  subscriber: ["user"],
  customer: ["user"],
  analytics: ["query", "chart"],
  sql: ["query"],
  revenue: ["chart"],
  sku: ["product"],
};

const segments = (path: string): string[] => path.split("/").filter(Boolean);

export function matchesPath(template: string, concrete: string): boolean {
  const [concretePath = ""] = concrete.split("?");
  const t = segments(template);
  const c = segments(concretePath);
  return t.length === c.length && t.every((part, i) => part.startsWith("{") || part === c[i]);
}

function mentionsField(fields: DocField[] | undefined, word: string): boolean {
  return (fields ?? []).some(
    (field) =>
      field.name.toLowerCase().includes(word) ||
      Boolean(field.description?.toLowerCase().includes(word)) ||
      mentionsField(field.fields, word),
  );
}

function score(op: DocOperation, terms: string[]): number {
  let total = 0;
  for (const term of terms) {
    const words = [term, ...(ALIASES[term] ?? [])];
    const best = Math.max(
      ...words.map((word) => {
        if (op.summary.toLowerCase().includes(word)) return 4;
        if (op.path.toLowerCase().includes(word)) return 3;
        if (op.group.toLowerCase().includes(word)) return 2;
        if (op.description?.toLowerCase().includes(word)) return 1;
        if (mentionsField(op.body, word)) return 0.5;
        return 0;
      }),
    );
    if (best === 0) return 0;
    total += best;
  }
  return total;
}

export function searchOperations(index: ApiDocsIndex, query: string): DocOperation[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return index.operations
    .map((op) => ({ op, score: score(op, terms) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => {
      return (
        b.score - a.score ||
        a.op.path.localeCompare(b.op.path) ||
        METHODS.indexOf(a.op.method) - METHODS.indexOf(b.op.method)
      );
    })
    .map((hit) => hit.op);
}

export function findOperations(index: ApiDocsIndex, path: string, method?: string): DocOperation[] {
  return index.operations.filter(
    (op) => matchesPath(op.path, path) && (!method || op.method === method.toUpperCase()),
  );
}

const line = (op: DocOperation): string => `${op.method.padEnd(6)} ${op.path}  — ${op.summary}`;

function renderFields(fields: DocField[], indent = "  "): string[] {
  return fields.flatMap((field) => {
    return [
      `${indent}${field.name}${field.required ? "" : "?"}: ${field.type}${field.description ? `  — ${field.description}` : ""}`,
      ...(field.example !== undefined ? [`${indent}  Example: ${JSON.stringify(field.example)}`] : []),
      ...(field.variants
        ? [`${indent}  one of:`, ...field.variants.flatMap((variant) => renderVariant(variant, `${indent}    `))]
        : renderFields(field.fields ?? [], `${indent}  `)),
    ];
  });
}

function renderVariant(variant: DocVariant, indent: string): string[] {
  return [
    `${indent}type: ${variant.tag}${variant.description ? `  — ${variant.description}` : ""}`,
    ...renderFields(variant.fields ?? [], `${indent}  `),
  ];
}

function renderOperation(op: DocOperation, commandFor?: (op: DocOperation) => string | undefined): string {
  const out = [
    `${op.method} ${op.path}`,
    `${op.summary} · ${op.group}${op.scope ? ` · needs ${op.scope}` : ""}`,
  ];
  if (op.description) out.push("", op.description);
  const path = op.params.filter((param) => param.in === "path");
  const query = op.params.filter((param) => param.in === "query");
  if (path.length) out.push("", "Path:", ...renderFields(path));
  if (query.length) out.push("", "Query:", ...renderFields(query));
  if (op.body)
    out.push("", "Body (JSON):", ...(op.body.length ? renderFields(op.body) : ["  (empty)"]));
  if (op.returns.length) out.push("", `Returns: ${op.returns.join(", ")}`);
  const fields = op.body?.length ? " -d field=value …" : "";
  const raw = `superwall ${op.method.toLowerCase()} ${op.path}${fields}`;
  const command = commandFor?.(op);
  out.push("", ...(command ? [`Call it: ${command}${fields}`, `Or: ${raw}`] : [`Call it: ${raw}`]));
  return out.join("\n");
}

export function renderApiDocs(index: ApiDocsIndex, query = "", method?: string, commandFor?: (op: DocOperation) => string | undefined): string {
  const header = `Superwall API ${index.version} — ${index.operations.length} endpoints`;
  const q = query.trim();
  if (!q) {
    const groups = new Map<string, number>();
    for (const op of index.operations) groups.set(op.group, (groups.get(op.group) ?? 0) + 1);
    return [
      header,
      "",
      ...[...groups]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([group, n]) => `  ${group} (${n})`),
      "",
      "Search: superwall api docs <words>   e.g. `api docs variant`, `api docs campaign placement`",
      "Detail: superwall api docs <path> [method]   e.g. `api docs /v2/campaigns/{id}/audiences post`",
    ].join("\n");
  }
  const [first = "", ...rest] = q.split(/\s+/);
  if (/^(get|post|put|patch|delete)$/i.test(first) && rest[0]?.startsWith("/")) {
    return renderApiDocs(index, rest.join(" "), first, commandFor);
  }
  if (q.startsWith("/")) {
    const ops = findOperations(index, q, method);
    if (ops.length === 0)
      return `${header}\n\nNo endpoint matches ${q}. Search instead: superwall api docs <words>.`;
    return ops.map((op) => renderOperation(op, commandFor)).join("\n\n────────\n\n");
  }
  const hits = searchOperations(index, q);
  if (hits.length === 0)
    return `${header}\n\nNothing matches "${q}". Run \`superwall api docs\` for every group.`;
  const [only] = hits;
  if (hits.length === 1 && only) return renderOperation(only, commandFor);
  const shown = hits.slice(0, SEARCH_HITS);
  return [
    `${hits.length} endpoints match "${q}":`,
    "",
    ...shown.map(line),
    ...(hits.length > shown.length
      ? [`… ${hits.length - shown.length} more — add a word to narrow it`]
      : []),
    "",
    "Detail: superwall api docs <path> [method]",
  ].join("\n");
}

export const METHOD = /^(get|post|put|patch|delete)$/i;

export function listMatchingOperations(index: ApiDocsIndex, query: string, method: string | undefined) {
  if (query.startsWith("/")) return findOperations(index, query, method);
  if (query) return searchOperations(index, query);
  return index.operations;
}
