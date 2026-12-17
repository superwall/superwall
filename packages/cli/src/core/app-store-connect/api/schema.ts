import type { CommandContext } from "@/program/command";
import { ensureAscIndex } from "@/core/app-store-connect/api/request";
import { downloadAscIndex, writeCachedIndex } from "@/core/app-store-connect/api/spec";
import { isRecord } from "@/core/json";
import { apiCall } from "@/ui/spinner";
import { formatReplacement, selectReplacement } from "./replaced";
import { type AscOperation, type Field, readCachedIndex } from "./spec";

function segments(path: string): string[] {
  const [pathOnly = ""] = path.split("?");
  return pathOnly.split("/").filter(Boolean);
}

function matches(tmpl: string[], concrete: string[]): boolean {
  if (tmpl.length !== concrete.length) return false;
  return tmpl.every((s, i) => {
    return s.startsWith("{") || concrete[i]?.startsWith("{") || s === concrete[i];
  });
}

export function lookupAscOp(
  method: string,
  rawPath: string,
): { path: string; op: AscOperation } | undefined {
  const m = method.toLowerCase();
  const concrete = segments(rawPath);
  for (const [tmpl, ops] of Object.entries(readCachedIndex().paths)) {
    const op = ops[m];
    if (op && matches(segments(tmpl), concrete)) return { path: tmpl, op };
  }
  return undefined;
}

function castAttr(field: Field | undefined, v: unknown): unknown {
  if (typeof v !== "string" || !field) return v;
  if (field.type === "boolean") {
    if (v === "true") return true;
    if (v === "false") return false;
  }
  if ((field.type === "integer" || field.type === "number") && v.trim() !== "") {
    const n = Number(v);
    if (!Number.isNaN(n)) return n;
  }
  return v;
}

const TOP_LEVEL_MEMBERS = new Set(["included", "meta"]);

function lastId(rawPath: string): string | undefined {
  const segs = segments(rawPath);
  const last = segs[segs.length - 1];
  return last && !last.startsWith("{") ? last : undefined;
}

function linkageIds(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(linkageIds);
  return [typeof value === "number" ? String(value) : value];
}

function buildLinkageBody(
  type: string,
  linkage: "one" | "many",
  rawPath: string,
  flat: Record<string, unknown>,
): Record<string, unknown> {
  if ("data" in flat) return flat;
  const name = segments(rawPath).at(-1);
  const rest: Record<string, unknown> = {};
  const ids: unknown[] = [];
  for (const [k, v] of Object.entries(flat)) {
    if (k === "id" || k === name) ids.push(...linkageIds(v));
    else rest[k] = v;
  }
  if (!ids.length) return flat;
  const items = ids.map((id) => ({ type, id }));
  const [first] = items;
  return { data: linkage === "many" || items.length > 1 ? items : first, ...rest };
}

const LINKAGE_OBJECT = '{"type":"…","id":"…"}';
const LINKAGE_SHAPE = `an id or ${LINKAGE_OBJECT}`;

function describeValue(value: unknown): string {
  return value === undefined ? "nothing" : JSON.stringify(value);
}

function linkageOf(name: string, target: string | undefined, value: unknown): { type: string | undefined; id: string } {
  if (typeof value === "string" || typeof value === "number") return { type: target, id: String(value) };
  if (isRecord(value)) {
    const extra = Object.keys(value).filter((key) => key !== "type" && key !== "id");
    if (extra.length)
      throw new Error(
        `-d ${name}: a relationship takes ${LINKAGE_SHAPE}, not ${extra.join(", ")}. Create the resource inline with included:=[{"type":…,"id":"\${local}",…}] and pass its id here.`,
      );
    if (typeof value.id !== "string" && typeof value.id !== "number")
      throw new Error(`-d ${name}: ${describeValue(value)} has no id. A relationship takes ${LINKAGE_SHAPE}.`);
    if (value.type !== undefined && typeof value.type !== "string")
      throw new Error(`-d ${name}: the type in ${describeValue(value)} must be a string.`);
    return { type: value.type ?? target, id: String(value.id) };
  }
  throw new Error(`-d ${name}: a relationship takes ${LINKAGE_SHAPE}, got ${describeValue(value)}.`);
}

function relationshipData(name: string, target: string | undefined, many: boolean, value: unknown): unknown {
  if (many) return (Array.isArray(value) ? value : [value]).map((item) => linkageOf(name, target, item));
  if (value === null) return null;
  if (Array.isArray(value))
    throw new Error(`-d ${name}: a to-one relationship takes one ${LINKAGE_SHAPE}, got a list ${describeValue(value)}.`);
  return linkageOf(name, target, value);
}

export function buildAscBody(
  op: AscOperation,
  method: string,
  rawPath: string,
  flat: Record<string, unknown>,
): Record<string, unknown> {
  if (!op.dataType) return flat;
  if (op.linkage) return buildLinkageBody(op.dataType, op.linkage, rawPath, flat);
  if (flat.data && typeof flat.data === "object") return flat;

  const topLevel: Record<string, unknown> = {};
  const attributes: Record<string, unknown> = {};
  const relationships: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) {
    const rel = op.relationships?.[k];
    if (TOP_LEVEL_MEMBERS.has(k) && !rel && !op.attributes?.[k]) {
      topLevel[k] = v;
    } else if (rel) {
      relationships[k] = { data: relationshipData(k, rel.target, rel.many === true, v) };
    } else {
      attributes[k] = castAttr(op.attributes?.[k], v);
    }
  }

  const data: Record<string, unknown> = { type: op.dataType };
  if (method.toLowerCase() === "patch") {
    const id = lastId(rawPath);
    if (id) data.id = id;
  }
  if (Object.keys(attributes).length) data.attributes = attributes;
  if (Object.keys(relationships).length) data.relationships = relationships;
  return { data, ...topLevel };
}

export function validateAscBody(
  op: AscOperation,
  method: string,
  body: Record<string, unknown>,
): string[] {
  if (op.linkage && op.dataType) return validateLinkage(op.dataType, op.linkage, body);
  const problems: string[] = [];
  if (op.dataType && !("data" in body)) problems.push(`missing data: the body needs data of type ${op.dataType}`);
  const data = isRecord(body.data) ? body.data : {};
  const attrs = isRecord(data.attributes) ? data.attributes : {};
  const rels = isRecord(data.relationships) ? data.relationships : {};
  const isPatch = method.toLowerCase() === "patch";

  for (const [name, f] of Object.entries(op.attributes ?? {})) {
    if (f.required && !isPatch && !(name in attrs))
      problems.push(`missing required attribute: ${name}`);
    const val = attrs[name];
    if (f.enum && typeof val === "string" && !f.enum.includes(val))
      problems.push(`${name} "${val}" not allowed — use ${f.enum.join("|")}`);
  }
  for (const [name, r] of Object.entries(op.relationships ?? {})) {
    if (r.required && !isPatch && !(name in rels))
      problems.push(`missing required relationship: ${name}${r.target ? ` → ${r.target}` : ""}`);
  }
  if (op.dataType) {
    for (const name of Object.keys(attrs))
      if (!op.attributes?.[name]) problems.push(`unknown attribute: ${JSON.stringify(name)}`);
    for (const name of Object.keys(rels))
      if (!op.relationships?.[name]) problems.push(`unknown relationship: ${JSON.stringify(name)}`);
  }
  problems.push(...validateLinkages(body, rels));
  return problems;
}

const LOCAL_ID = /^\$\{.+\}$/;

function validateLinkages(body: Record<string, unknown>, rels: Record<string, unknown>): string[] {
  const included = Array.isArray(body.included) ? body.included : [];
  const inlined = new Set<string>();
  const problems: string[] = [];
  included.forEach((entry, i) => {
    if (isRecord(entry) && typeof entry.type === "string" && typeof entry.id === "string")
      inlined.add(`${entry.type} ${entry.id}`);
    else problems.push(`included[${i}] needs a string type and id`);
  });
  const check = (where: string, relationships: Record<string, unknown>) => {
    for (const [name, rel] of Object.entries(relationships)) {
      if (!isRecord(rel) || !("data" in rel) || rel.data === null) continue;
      const label = `${where}${name}`;
      for (const item of Array.isArray(rel.data) ? rel.data : [rel.data]) {
        if (!isRecord(item) || typeof item.type !== "string" || typeof item.id !== "string") {
          problems.push(`${label} → ${describeValue(item)} must be ${LINKAGE_OBJECT} with string values`);
          continue;
        }
        if (item.id === "[object Object]") {
          problems.push(`${label} → ${describeValue(item)} isn't an id: pass the id itself or ${LINKAGE_OBJECT}`);
          continue;
        }
        if (LOCAL_ID.test(item.id) && !inlined.has(`${item.type} ${item.id}`))
          problems.push(`${label} → ${item.id} has no included ${item.type} with that id`);
      }
    }
  };
  check("", rels);
  included.forEach((entry, i) => {
    if (isRecord(entry) && isRecord(entry.relationships)) check(`included[${i}].`, entry.relationships);
  });
  return problems;
}

function validateLinkage(type: string, linkage: "one" | "many", body: Record<string, unknown>): string[] {
  const shape = linkage === "many" ? `[{type: ${type}, id}]` : `{type: ${type}, id}`;
  const problems: string[] = [];
  for (const key of Object.keys(body))
    if (key !== "data") problems.push(`unknown field: ${JSON.stringify(key)} — pass the ${type} id as -d id=<${type} id>`);
  if (!("data" in body)) {
    problems.push(`missing data: pass the ${type} id as -d id=<${type} id>`);
    return problems;
  }
  if (linkage === "one" && body.data === null) return problems;
  const items = linkage === "many" ? body.data : [body.data];
  const identifies = (item: unknown) => isRecord(item) && typeof item.id === "string" && item.type === type;
  if (!Array.isArray(items) || !items.every(identifies)) problems.push(`data must be ${shape}`);
  return problems;
}

function exampleInvocation(method: string, path: string, op: AscOperation): string {
  const parts = [`superwall asc ${method.toLowerCase()} ${path}`];
  if (op.linkage) return [...parts, `-d id=<${op.dataType} id>`].join(" ");
  for (const [name, f] of Object.entries(op.attributes ?? {})) {
    if (!f.required) continue;
    parts.push(`-d ${name}=${f.enum ? f.enum[0] : `<${f.type ?? "value"}>`}`);
  }
  for (const [name, r] of Object.entries(op.relationships ?? {})) {
    if (r.required) parts.push(`-d ${name}=<${r.target ?? "id"} id>`);
  }
  return parts.join(" ");
}

function renderOp(method: string, path: string, op: AscOperation): string {
  const lines: string[] = [];
  lines.push(`### ${method.toUpperCase()} ${path}`);
  if (op.summary) lines.push(op.summary);
  const replaced = selectReplacement(method, path);
  if (replaced) lines.push(`> ⚠ ${formatReplacement(replaced)}`);
  else if (op.deprecated) lines.push("> ⚠ Deprecated in the App Store Connect API.");
  const attrs = Object.entries(op.attributes ?? {});
  const rels = Object.entries(op.relationships ?? {});
  if (op.linkage === "one") lines.push("", `Body → \`data: {type: ${op.dataType}, id}\``);
  else if (op.linkage === "many") lines.push("", `Body → \`data: [{type: ${op.dataType}, id}]\``);
  else if (op.dataType) lines.push("", `Body → \`data.type: ${op.dataType}\``);
  if (attrs.length) {
    lines.push("", "Attributes:");
    for (const [name, f] of attrs) {
      const kind = f.enum ? f.enum.join("|") : (f.type ?? "");
      lines.push(`  - ${name}  ${kind}${f.required ? "  (required)" : ""}`);
    }
  }
  if (rels.length) {
    lines.push("", "Relationships:");
    for (const [name, r] of rels)
      lines.push(
        `  - ${name} → ${r.target ?? "?"}${r.many ? "[]" : ""}${r.required ? "  (required)" : ""}`,
      );
  }
  if (op.query?.length) lines.push("", `Query: ${op.query.map((q) => `\`${q}\``).join(", ")}`);
  lines.push("", "Example:", `  ${exampleInvocation(method, path, op)}`);
  return lines.join("\n");
}

export function renderAscDocs(query: string, verb?: string): string {
  const idx = readCachedIndex();
  const header = `App Store Connect API — spec ${idx.specVersion}\n`;

  if (!query.trim()) {
    const roots = new Set<string>();
    for (const tmpl of Object.keys(idx.paths)) if (segments(tmpl).length === 2) roots.add(tmpl);
    const list = [...roots].sort();
    return (
      `${header}\n${list.length} top-level resources. ` +
      "Run `asc docs <path> [verb]` for a schema, or `asc docs <search term>` to filter.\n\n" +
      list.join("\n")
    );
  }

  if (query.startsWith("/")) {
    const concrete = segments(query);
    const out: string[] = [];
    for (const [tmpl, ops] of Object.entries(idx.paths)) {
      if (!matches(segments(tmpl), concrete)) continue;
      for (const [method, op] of Object.entries(ops)) {
        if (verb && method !== verb.toLowerCase()) continue;
        out.push(renderOp(method, tmpl, op));
      }
    }
    if (!out.length)
      return `${header}\nNo operation matches ${query}. Try \`asc docs <search term>\`.`;
    return `${header}\n${out.join("\n\n")}`;
  }

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits: string[] = [];
  for (const [tmpl, ops] of Object.entries(idx.paths)) {
    for (const [method, op] of Object.entries(ops)) {
      const hay = `${tmpl} ${op.summary ?? ""} ${op.opId ?? ""}`.toLowerCase();
      if (!terms.every((t) => hay.includes(t))) continue;
      const replaced = selectReplacement(method, tmpl);
      hits.push(
        `${method.toUpperCase().padEnd(6)} ${tmpl}${op.summary ? `  — ${op.summary}` : ""}${replaced ? `  ⚠ replaced: use ${replaced.use}` : ""}`,
      );
    }
  }
  if (!hits.length) return `${header}\nNothing matches "${query}".`;
  return `${header}\n${hits.slice(0, 60).join("\n")}${hits.length > 60 ? `\n… ${hits.length - 60} more` : ""}\n\nRun \`asc docs <path> [verb]\` for a full schema.`;
}

interface AscDocsInput {
  args: { query: string[]; };
  flags: { refresh: boolean; quiet: boolean; };
}

export async function runAscDocs(ctx: CommandContext<"none">, { args, flags }: AscDocsInput): Promise<void> {
  const [first = "", second] = args.query;
  const path = first.startsWith("/");
  const query = path ? first : args.query.join(" ");
  const verb = path ? second : undefined;

  if (flags.refresh && flags.quiet) {
    writeCachedIndex(await downloadAscIndex());
    if (!query) return;
  } else if (flags.refresh) {
    const index = await apiCall(ctx, "Updating App Store Connect schema", () => downloadAscIndex());
    writeCachedIndex(index);
    if (!query && ctx.json) return ctx.output.data({ specVersion: index.specVersion });
    if (!query) return void process.stdout.write(`App Store Connect schema updated — spec ${index.specVersion}\n`);
  }

  await ensureAscIndex(ctx);
  const md = renderAscDocs(query, verb);
  if (ctx.json) return ctx.output.data({ markdown: md });
  process.stdout.write(`${md}\n`);
}
