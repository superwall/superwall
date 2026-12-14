import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  API_CACHE_FILE,
  API_INDEX_FORMAT,
  deriveApiIndex,
  downloadApiIndex,
  findOperations,
  listMatchingOperations,
  resolveApiIndex,
  matchesPath,
  renderApiDocs,
  searchOperations,
  type ApiDocsIndex,
} from "@/core/api/reference";
import { cache, readJson } from "@/core/state/store";
import { restoreFetch, useFetch } from "../../helpers/fetch";
import { clearHomes, useHome } from "../../helpers/home";

afterEach(() => {
  clearHomes();
  restoreFetch();
});

const spec = {
  info: { version: "2.0.0" },
  paths: {
    "/v2/campaigns/{id}/audiences/{audience_id}/variants": {
      post: {
        tags: ["Campaigns V2"],
        summary: "Create Variant",
        description:
          "Adds a variant (treatment or holdout) to an audience. Requires campaigns:write scope.",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { name: "audience_id", in: "path", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["type", "paywall"],
                properties: {
                  type: {
                    anyOf: [
                      { type: "string", enum: ["treatment"] },
                      { type: "string", enum: ["holdout"] },
                    ],
                    description: "Treatment or holdout",
                  },
                  paywall: { anyOf: [{ type: "string" }, { type: "null" }] },
                  percentage: { type: "number" },
                  rules: {
                    type: "array",
                    items: {
                      type: "object",
                      required: ["field"],
                      properties: { field: { type: "string" } },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { id: { type: "string" }, percentage: { type: "number" } },
                },
              },
            },
          },
          "400": { description: "bad" },
        },
      },
    },
    "/v2/paywalls": {
      get: {
        tags: ["Paywalls V2"],
        summary: "List Paywalls",
        description: "Requires paywalls:read scope.",
        parameters: [
          { name: "application_id", in: "query", required: true, schema: { type: "string" } },
        ],
        responses: {},
      },
      post: { tags: ["Paywalls V2"], summary: "Create Paywall", responses: {} },
    },
    "/v2/internal/secret": { get: { summary: "Internal", responses: {} } },
  },
};

const index = (): ApiDocsIndex => deriveApiIndex(spec);

test("the index keeps each endpoint's group, scope, parameters, body and returned fields", () => {
  const ops = index().operations;
  assert.equal(ops.length, 3, "internal endpoints are left out");
  const variant = ops.find((op) => op.summary === "Create Variant")!;
  assert.equal(variant.group, "Campaigns");
  assert.equal(variant.scope, "campaigns:write");
  assert.deepEqual(
    variant.params.map((p) => [p.name, p.in, p.required]),
    [
      ["id", "path", true],
      ["audience_id", "path", true],
    ],
  );
  assert.deepEqual(
    variant.body!.map((f) => [f.name, f.type, f.required]),
    [
      ["type", '"treatment" | "holdout"', true],
      ["paywall", "string | null", true],
      ["percentage", "number", false],
      ["rules", "object[]", false],
    ],
  );
  assert.deepEqual(
    variant.body![3]!.fields!.map((f) => f.name),
    ["field"],
  );
  assert.deepEqual(variant.returns, ["id", "percentage"]);
});

test("a concrete path with ids finds its template, and a method narrows it", () => {
  assert.ok(
    matchesPath(
      "/v2/campaigns/{id}/audiences/{audience_id}/variants",
      "/v2/campaigns/12/audiences/3/variants",
    ),
  );
  assert.ok(!matchesPath("/v2/paywalls", "/v2/paywalls/1"));
  assert.equal(findOperations(index(), "/v2/paywalls?application_id=1").length, 2);
  assert.deepEqual(
    findOperations(index(), "/v2/paywalls", "post").map((op) => op.summary),
    ["Create Paywall"],
  );
});

test("search ranks summary hits first and understands words agents use for the same thing", () => {
  assert.deepEqual(
    searchOperations(index(), "paywall").map((op) => op.summary),
    ["List Paywalls", "Create Paywall", "Create Variant"],
  );
  assert.deepEqual(
    searchOperations(index(), "experiment").map((op) => op.summary),
    ["Create Variant"],
  );
  assert.deepEqual(
    searchOperations(index(), "a/b test").map((op) => op.summary),
    ["Create Variant"],
  );
  assert.deepEqual(searchOperations(index(), "variant nothing-like-this"), []);
});

test("rendering lists groups, a search's hits, or one endpoint in full", () => {
  assert.match(
    renderApiDocs(index()),
    /Superwall API 2\.0\.0 — 3 endpoints[\s\S]*Campaigns \(1\)[\s\S]*Paywalls \(2\)/,
  );
  assert.match(renderApiDocs(index(), "paywalls"), /2 endpoints match "paywalls"/);
  const one = renderApiDocs(index(), "/v2/campaigns/1/audiences/2/variants", "POST");
  assert.match(one, /needs campaigns:write/);
  assert.match(one, /type: "treatment" \| "holdout"  — Treatment or holdout/);
  assert.match(one, /percentage\?: number/);
  assert.match(one, /\n    field: string/);
  assert.match(one, /Call it: superwall post \/v2\/campaigns/);
  assert.match(renderApiDocs(index(), "post /v2/paywalls"), /^POST \/v2\/paywalls/);
  assert.match(renderApiDocs(index(), "/v2/nope"), /No endpoint matches \/v2\/nope/);
  assert.match(renderApiDocs(index(), "zzz"), /Nothing matches "zzz"/);
});

test("the reference is cached a day, refreshed on demand, and a stale copy answers offline", async () => {
  useHome();
  let fetches = 0;
  const fetchIndex = async () => {
    fetches++;
    return { ...index(), version: `v${fetches}` };
  };
  assert.equal((await resolveApiIndex({ fetchIndex })).version, "v1");
  assert.equal((await resolveApiIndex({ fetchIndex })).version, "v1");
  assert.equal(fetches, 1);
  assert.equal((await resolveApiIndex({ refresh: true, fetchIndex })).version, "v2");
  const offline = async (): Promise<ApiDocsIndex> => {
    throw new Error("offline");
  };
  assert.equal((await resolveApiIndex({ refresh: true, fetchIndex: offline })).version, "v2");
});

test("with nothing cached and no network, loading says why", async () => {
  useHome();
  await assert.rejects(
    resolveApiIndex({ fetchIndex: async () => Promise.reject(new Error("offline")) }),
    /offline/,
  );
});

const edgeSpec = {
  paths: {
    "/v2/things": {
      get: {
        operationId: "listThings",
        parameters: [
          { name: "q", in: "query", description: "  Free\n text  " },
          { name: "kind", in: "query", schema: { const: "a" } },
          { name: "size", in: "query", schema: { enum: [1, 2] } },
          { name: "maybe", in: "query", schema: { type: ["string", "null"] } },
        ],
        responses: { "200": { content: { "application/json": { schema: { anyOf: [{ type: "null" }] } } } } },
      },
      post: {
        requestBody: { content: { "text/plain": {} } },
        responses: {},
      },
      put: {
        summary: "Replace Thing",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                properties: {
                  a: { properties: { b: { properties: { c: { properties: { d: { type: "string" } } } } } } },
                  loose: {},
                  either: { oneOf: [{ type: "string" }, { properties: { x: { type: "string" } } }] },
                },
              },
            },
          },
        },
        responses: {},
      },
    },
  },
};

test("the index fills in defaults and describes loosely typed schemas", () => {
  const derived = deriveApiIndex(edgeSpec);
  assert.equal(derived.version, "?");
  const [list, create, replace] = derived.operations;
  assert.equal(list?.summary, "listThings");
  assert.equal(list?.group, "Other");
  assert.deepEqual(list?.params, [
    { name: "q", in: "query", type: "any", required: false, description: "Free text" },
    { name: "kind", in: "query", type: '"a"', required: false },
    { name: "size", in: "query", type: "1 | 2", required: false },
    { name: "maybe", in: "query", type: "string | null", required: false },
  ]);
  assert.deepEqual(list?.returns, []);
  assert.equal(create?.summary, "/v2/things");
  assert.deepEqual(create?.body, []);
  assert.deepEqual(replace?.body, [
    {
      name: "a",
      type: "object",
      required: false,
      fields: [{ name: "b", type: "object", required: false, fields: [{ name: "c", type: "object", required: false }] }],
    },
    { name: "loose", type: "any", required: false },
    { name: "either", type: "string | object", required: false, fields: [{ name: "x", type: "string", required: false }] },
  ]);
  assert.deepEqual(deriveApiIndex({}).operations, []);
});

const frequencySpec = {
  paths: {
    "/v2/campaigns/{id}/audiences/{audience_id}": {
      patch: {
        summary: "Update Audience",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  frequency_limit: {
                    anyOf: [
                      {
                        type: "object",
                        required: ["occurrences", "interval"],
                        properties: {
                          occurrences: { type: "integer" },
                          interval: {
                            anyOf: [
                              {
                                type: "object",
                                required: ["type"],
                                properties: { type: { type: "string", enum: ["infinity"] } },
                              },
                              {
                                type: "object",
                                required: ["type", "minutes"],
                                properties: {
                                  type: { type: "string", enum: ["minutes"] },
                                  minutes: { type: "integer", description: "Length of the rolling window in minutes" },
                                },
                              },
                            ],
                            description: "Time window for a frequency limit",
                          },
                        },
                      },
                      { type: "null" },
                    ],
                    description: "Set the per-user frequency limit, or null to remove it.",
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            content: {
              "application/json": {
                schema: {
                  oneOf: [
                    { type: "object", properties: { id: { type: "string" }, frequency_limit: {} } },
                    { type: "object", properties: { id: { type: "string" }, deleted: { type: "boolean" } } },
                  ],
                },
              },
            },
          },
        },
      },
    },
  },
};

test("a union body field shows the fields of every branch, required only where every branch requires them", () => {
  const [update] = deriveApiIndex(frequencySpec).operations;
  assert.deepEqual(update?.body, [
    {
      name: "frequency_limit",
      type: "object | null",
      required: false,
      description: "Set the per-user frequency limit, or null to remove it.",
      fields: [
        { name: "occurrences", type: "integer", required: true },
        {
          name: "interval",
          type: "object",
          required: true,
          description: "Time window for a frequency limit",
          fields: [
            { name: "type", type: '"infinity" | "minutes"', required: true },
            { name: "minutes", type: "integer", required: false, description: "Length of the rolling window in minutes" },
          ],
          variants: [
            { tag: '"infinity"' },
            {
              tag: '"minutes"',
              fields: [{ name: "minutes", type: "integer", required: true, description: "Length of the rolling window in minutes" }],
            },
          ],
        },
      ],
    },
  ]);
  assert.deepEqual(update?.returns, ["id", "frequency_limit", "deleted"]);
  assert.match(
    renderApiDocs(deriveApiIndex(frequencySpec), "/v2/campaigns/1/audiences/2", "patch"),
    /\n {2}frequency_limit\?: object \| null .*\n {4}occurrences: integer\n {4}interval: object .*\n {6}one of:\n {8}type: "infinity"\n {8}type: "minutes"\n {10}minutes: integer/,
  );
});

test("an enum literal that contains a pipe stays whole, alone or merged across branches", () => {
  const body = (schema: Record<string, unknown>) =>
    deriveApiIndex({
      paths: {
        "/v2/x": {
          post: {
            requestBody: { content: { "application/json": { schema } } },
            responses: { "200": {} },
          },
        },
      },
    }).operations[0]?.body;
  assert.deepEqual(body({ properties: { mode: { enum: ["a | b", "a | c"] } } }), [
    { name: "mode", type: '"a | b" | "a | c"', required: false },
  ]);
  assert.deepEqual(
    body({
      anyOf: [
        { properties: { mode: { enum: ["a | b"] } } },
        { properties: { mode: { enum: ["a | b", "a | c"] } } },
      ],
    }),
    [{ name: "mode", type: '"a | b" | "a | c"', required: false }],
  );
});

test("search finds an endpoint by a body field's name or description, below every other kind of hit", () => {
  const frequency: ApiDocsIndex = {
    ...deriveApiIndex(frequencySpec),
    operations: [
      ...deriveApiIndex(frequencySpec).operations,
      { method: "GET", path: "/v2/frequency", group: "Other", summary: "Frequency Report", params: [], returns: [] },
    ],
  };
  assert.deepEqual(
    searchOperations(frequency, "frequency").map((op) => op.summary),
    ["Frequency Report", "Update Audience"],
  );
  assert.deepEqual(searchOperations(frequency, "rolling").map((op) => op.summary), ["Update Audience"]);
  assert.deepEqual(searchOperations(index(), "rules field").map((op) => op.summary), ["Create Variant"]);
  assert.deepEqual(searchOperations(frequency, "nothing-like-this"), []);
});

test("one search hit shows the endpoint in full, and an empty body says so", () => {
  const derived = deriveApiIndex(edgeSpec);
  assert.equal(
    renderApiDocs(derived, "listThings"),
    [
      "GET /v2/things",
      "listThings · Other",
      "",
      "Query:",
      "  q?: any  — Free text",
      '  kind?: "a"',
      "  size?: 1 | 2",
      "  maybe?: string | null",
      "",
      "Call it: superwall get /v2/things",
    ].join("\n"),
  );
  assert.match(renderApiDocs(derived, "/v2/things", "post"), /\nBody \(JSON\):\n {2}\(empty\)\n\nCall it: superwall post \/v2\/things$/);
  assert.match(renderApiDocs(index(), "/v2/paywalls", "get"), /\n\nRequires paywalls:read scope\.\n\nQuery:\n {2}application_id: string\n/);
});

test("a long search shows forty hits and counts the rest", () => {
  const many = {
    paths: Object.fromEntries(
      Array.from({ length: 45 }, (_, i) => [`/v2/widgets/${String(i).padStart(2, "0")}`, { get: { summary: `Widget ${i}`, responses: {} } }]),
    ),
  };
  const out = renderApiDocs(deriveApiIndex(many), "widget");
  const lines = out.split("\n");
  assert.equal(lines[0], '45 endpoints match "widget":');
  assert.equal(lines.filter((entry) => entry.startsWith("GET ")).length, 40);
  assert.ok(lines.includes("… 5 more — add a word to narrow it"));
});

test("listMatchingOperations answers a path, words, or everything", () => {
  const all = index();
  assert.deepEqual(listMatchingOperations(all, "/v2/paywalls", "post").map((op) => op.summary), ["Create Paywall"]);
  assert.deepEqual(listMatchingOperations(all, "experiment", undefined).map((op) => op.summary), ["Create Variant"]);
  assert.equal(listMatchingOperations(all, "", undefined), all.operations);
});

test("the reference downloads from the API host and says when it can't", async () => {
  useHome();
  const host = process.env.SUPERWALL_API_HOST;
  process.env.SUPERWALL_API_HOST = "https://api.example.com";
  try {
    const log = useFetch([{ match: "/openapi.json", body: spec }]);
    const fresh = await resolveApiIndex();
    assert.deepEqual(log.map((entry) => entry.url), ["https://api.example.com/openapi.json"]);
    assert.equal(fresh.version, "2.0.0");
    useFetch([{ match: "/openapi.json", status: 503 }]);
    assert.equal((await resolveApiIndex({ refresh: true })).version, "2.0.0");
  } finally {
    if (host === undefined) delete process.env.SUPERWALL_API_HOST;
    else process.env.SUPERWALL_API_HOST = host;
  }
  useHome();
  useFetch([{ match: "/openapi.json", status: 503 }]);
  await assert.rejects(resolveApiIndex(), { message: "Couldn't fetch the Superwall API reference (HTTP 503)." });
});

test("a reference download that never answers gives up, and the cached copy answers", async () => {
  useHome();
  const host = process.env.SUPERWALL_API_HOST;
  process.env.SUPERWALL_API_HOST = "https://api.example.com";
  try {
    useFetch([{ match: "/openapi.json", stall: true }]);
    await assert.rejects(downloadApiIndex(20), {
      message: "The Superwall API reference at https://api.example.com/openapi.json didn't answer within 0.02s.",
    });
    await assert.rejects(resolveApiIndex({ fetchIndex: () => downloadApiIndex(20) }), /didn't answer within 0\.02s/);

    useFetch([{ match: "/openapi.json", body: spec }]);
    assert.equal((await resolveApiIndex()).version, "2.0.0");
    useFetch([{ match: "/openapi.json", stall: true }]);
    const cached = await resolveApiIndex({ refresh: true, fetchIndex: () => downloadApiIndex(20) });
    assert.equal(cached.version, "2.0.0");
  } finally {
    if (host === undefined) delete process.env.SUPERWALL_API_HOST;
    else process.env.SUPERWALL_API_HOST = host;
  }
});

test("a reference download that can't connect keeps its own failure", async () => {
  useHome();
  useFetch([{ match: "/openapi.json", fail: true }]);
  await assert.rejects(downloadApiIndex(), /offline:/);
});

test("an endpoint a resource command covers names it first and the raw verb after", () => {
  const commandFor = (op: { method: string; path: string }) => (op.method === "POST" ? "superwall campaigns variants create <campaign> <audience>" : undefined);
  const one = renderApiDocs(index(), "post /v2/campaigns/1/audiences/2/variants", undefined, commandFor);
  assert.match(
    one,
    /\n\nCall it: superwall campaigns variants create <campaign> <audience> -d field=value …\nOr: superwall post \/v2\/campaigns\/\{id\}\/audiences\/\{audience_id\}\/variants -d field=value …$/,
  );
  assert.match(renderApiDocs(index(), "create variant", undefined, commandFor), /\nCall it: superwall campaigns variants create/);
  assert.match(renderApiDocs(index(), "/v2/paywalls", "get", commandFor), /\n\nCall it: superwall get \/v2\/paywalls$/);
  assert.doesNotMatch(renderApiDocs(index(), "/v2/paywalls", "get", commandFor), /\nOr: /);
});

const ruleExample = {
  operator: "and",
  conditions: [
    {
      type: "condition",
      lhs: { type: "property", value: "params.paywall_id" },
      operator: "eq",
      rhs: { type: "string", value: "42" },
    },
  ],
};

const refSpec = {
  components: {
    schemas: {
      RuleConditions: {
        type: "object",
        required: ["operator", "conditions"],
        description: "Structured audience targeting rule",
        examples: [ruleExample, { operator: "or", conditions: [] }],
        properties: {
          operator: { type: "string", enum: ["and", "or"] },
          conditions: { type: "array", items: { $ref: "#/components/schemas/RuleCondition" } },
        },
      },
      RuleCondition: {
        anyOf: [
          {
            type: "object",
            required: ["type", "lhs"],
            properties: {
              type: { type: "string", enum: ["condition"] },
              lhs: { type: "object", properties: { value: { type: "string" } } },
            },
          },
          {
            type: "object",
            required: ["type", "conditions"],
            properties: {
              type: { type: "string", enum: ["group"] },
              conditions: { type: "array", items: { $ref: "#/components/schemas/RuleCondition" } },
            },
          },
        ],
      },
      Loop: { $ref: "#/components/schemas/Loop" },
      Nested: { type: "array", items: { $ref: "#/components/schemas/Nested" } },
      Price: { type: "integer", example: 999 },
    },
  },
  paths: {
    "/v2/campaigns/{id}/audiences/{audience_id}": {
      patch: {
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  rule_conditions: {
                    anyOf: [{ $ref: "#/components/schemas/RuleConditions" }],
                    description: "Structured targeting rule.",
                  },
                  rule: { $ref: "#/components/schemas/RuleConditions" },
                  loop: { $ref: "#/components/schemas/Loop" },
                  nested: { $ref: "#/components/schemas/Nested" },
                  price: { anyOf: [{ type: "null" }, { $ref: "#/components/schemas/Price" }] },
                  missing: { $ref: "#/components/schemas/Missing" },
                  plain: { anyOf: [{ type: "string" }, { type: "null" }] },
                },
              },
            },
          },
        },
        responses: {
          "200": { content: { "application/json": { schema: { $ref: "#/components/schemas/RuleConditions" } } } },
        },
      },
    },
  },
};

test("a body field that points at a component shows that component's fields and its first example", () => {
  const [update] = deriveApiIndex(refSpec).operations;
  const [ruleConditions, rule] = update?.body ?? [];
  assert.deepEqual(ruleConditions, {
    name: "rule_conditions",
    type: "object",
    required: false,
    description: "Structured targeting rule.",
    example: ruleExample,
    fields: [
      { name: "operator", type: '"and" | "or"', required: true },
      {
        name: "conditions",
        type: "object[]",
        required: true,
        fields: [
          { name: "type", type: '"condition" | "group"', required: true },
          { name: "lhs", type: "object", required: false },
          { name: "conditions", type: "object[]", required: false, variants: [{ tag: '"condition"' }, { tag: '"group"' }] },
        ],
        variants: [
          { tag: '"condition"', fields: [{ name: "lhs", type: "object", required: true }] },
          {
            tag: '"group"',
            fields: [{ name: "conditions", type: "object[]", required: true, variants: [{ tag: '"condition"' }, { tag: '"group"' }] }],
          },
        ],
      },
    ],
  });
  assert.equal(rule?.description, "Structured audience targeting rule");
  assert.deepEqual(update?.returns, ["operator", "conditions"]);
  const out = renderApiDocs(deriveApiIndex(refSpec), "/v2/campaigns/1/audiences/2", "patch");
  assert.ok(out.includes(`  rule_conditions?: object  — Structured targeting rule.\n    Example: ${JSON.stringify(ruleExample)}\n    operator: "and" | "or"`));
});

test("a recursive or dangling component reference ends instead of looping", () => {
  const body = deriveApiIndex(refSpec).operations[0]?.body ?? [];
  const field = (name: string) => body.find((entry) => entry.name === name);
  assert.deepEqual(field("loop"), { name: "loop", type: "Loop", required: false });
  assert.deepEqual(field("nested"), { name: "nested", type: "Nested[]", required: false });
  assert.deepEqual(field("price"), { name: "price", type: "null | integer", required: false, example: 999 });
  assert.deepEqual(field("missing"), { name: "missing", type: "any", required: false });
  assert.deepEqual(field("plain"), { name: "plain", type: "string | null", required: false });
});

const tagged = (type: string, description?: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: "object",
  required: ["type", ...required],
  ...(description ? { description } : {}),
  properties: { type: { type: "string", enum: [type] }, ...properties },
});

const entitlementSpec = {
  components: {
    schemas: {
      RuleConditions: {
        type: "object",
        required: ["operator", "conditions"],
        properties: {
          operator: { type: "string", enum: ["and", "or"] },
          conditions: { type: "array", items: { $ref: "#/components/schemas/RuleCondition" } },
          entitlements: {
            type: "object",
            required: ["type", "rule"],
            description: "Entitlement gate",
            properties: {
              type: { type: "string", enum: ["entitlement"] },
              rule: {
                description: "Which users pass",
                anyOf: [
                  tagged("no_active_entitlements", "Unsubscribed users only"),
                  tagged("always_true", "Every user"),
                  tagged(
                    "entitlement_conditions",
                    "Named entitlements in a status",
                    {
                      conditions: {
                        type: "array",
                        items: tagged("entitlement_condition", undefined, { identifier: { type: "string" } }, ["identifier"]),
                      },
                    },
                    ["conditions"],
                  ),
                  { type: "object", properties: { type: { const: "any_in_trial" } } },
                ],
              },
            },
          },
        },
      },
      RuleCondition: {
        anyOf: [
          tagged("condition", "A comparison", { lhs: { type: "object", properties: { value: { type: "string" } } } }, ["lhs"]),
          tagged("group", "Nested conditions", { conditions: { type: "array", items: { $ref: "#/components/schemas/RuleCondition" } } }, ["conditions"]),
        ],
      },
    },
  },
  paths: {
    "/v2/campaigns/{id}/audiences/{audience_id}": {
      patch: {
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  rule_conditions: { anyOf: [{ $ref: "#/components/schemas/RuleConditions" }], description: "Structured targeting rule." },
                  mixed: { anyOf: [tagged("a"), { type: "object", properties: { other: { type: "string" } } }] },
                  widened: { anyOf: [tagged("a"), { type: "object", properties: { type: { type: "string", enum: ["b", "c"] } } }] },
                  single: { anyOf: [tagged("only"), { type: "null" }] },
                },
              },
            },
          },
        },
        responses: { "200": {} },
      },
    },
  },
};

test("a union whose options each carry one type value lists every variant, even where the depth limit stops its fields", () => {
  const out = renderApiDocs(deriveApiIndex(entitlementSpec), "/v2/campaigns/1/audiences/2", "patch");
  assert.ok(
    out.includes(
      [
        "    entitlements?: object  — Entitlement gate",
        '      type: "entitlement"',
        "      rule: object  — Which users pass",
        "        one of:",
        '          type: "no_active_entitlements"  — Unsubscribed users only',
        '          type: "always_true"  — Every user',
        '          type: "entitlement_conditions"  — Named entitlements in a status',
        '          type: "any_in_trial"',
        "  mixed?: object",
      ].join("\n"),
    ),
    out,
  );
});

test("a variant shows its own fields, and a recursive group of variants ends at the depth limit", () => {
  const out = renderApiDocs(deriveApiIndex(entitlementSpec), "/v2/campaigns/1/audiences/2", "patch");
  assert.ok(
    out.includes(
      [
        "    conditions: object[]",
        "      one of:",
        '        type: "condition"  — A comparison',
        "          lhs: object",
        '        type: "group"  — Nested conditions',
        "          conditions: object[]",
        "            one of:",
        '              type: "condition"  — A comparison',
        '              type: "group"  — Nested conditions',
        "    entitlements?: object",
      ].join("\n"),
    ),
    out,
  );
  const [ruleConditions] = deriveApiIndex(entitlementSpec).operations[0]?.body ?? [];
  const conditions = ruleConditions?.fields?.find((field) => field.name === "conditions");
  assert.deepEqual(conditions?.fields?.map((field) => field.name), ["type", "lhs", "conditions"]);
  assert.deepEqual(conditions?.variants?.[0], {
    tag: '"condition"',
    description: "A comparison",
    fields: [{ name: "lhs", type: "object", required: true }],
  });
});

test("a union with an untagged, multi-valued or lone option keeps today's merged fields", () => {
  const body = deriveApiIndex(entitlementSpec).operations[0]?.body ?? [];
  const field = (name: string) => body.find((entry) => entry.name === name);
  assert.equal(field("mixed")?.variants, undefined);
  assert.deepEqual(field("mixed")?.fields?.map((entry) => entry.name), ["type", "other"]);
  assert.equal(field("widened")?.variants, undefined);
  assert.equal(field("widened")?.fields?.[0]?.type, '"a" | "b" | "c"');
  assert.equal(field("single")?.variants, undefined);
});

test("a union with one untagged option renders the merged fields of every branch, with no variant list", () => {
  const out = renderApiDocs(deriveApiIndex(entitlementSpec), "/v2/campaigns/1/audiences/2", "patch");
  const mixed = out.split("\n").findIndex((line) => line.startsWith("  mixed?: object"));
  assert.deepEqual(out.split("\n").slice(mixed, mixed + 3), ["  mixed?: object", '    type?: "a"', "    other?: string"]);
});

test("properties beside a tagged union are listed under every variant", () => {
  const spec = {
    info: { version: "1" },
    paths: {
      "/v2/things": {
        post: {
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    thing: {
                      type: "object",
                      required: ["id"],
                      properties: { id: { type: "string", description: "Shared id" } },
                      anyOf: [
                        { type: "object", required: ["type"], properties: { type: { enum: ["a"] }, size: { type: "number" } } },
                        { type: "object", required: ["type"], properties: { type: { const: "b" } } },
                        { type: "null" },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
  const out = renderApiDocs(deriveApiIndex(spec), "/v2/things", "post").split("\n");
  const start = out.findIndex((line) => line.startsWith("  thing?:"));
  assert.deepEqual(out.slice(start + 1, start + 7), [
    "    one of:",
    '      type: "a"',
    "        id: string  — Shared id",
    "        size?: number",
    '      type: "b"',
    "        id: string  — Shared id",
  ]);
});

test("an index cached by an older CLI is downloaded again at once, and still answers offline", async () => {
  useHome();
  const { format: _format, ...old } = { ...index(), version: "old" };
  cache().write(API_CACHE_FILE, JSON.stringify(old));
  const offline = async (): Promise<ApiDocsIndex> => {
    throw new Error("offline");
  };
  assert.equal((await resolveApiIndex({ fetchIndex: offline })).version, "old");
  let fetches = 0;
  const fetchIndex = async () => {
    fetches++;
    return { ...index(), version: "new" };
  };
  assert.equal((await resolveApiIndex({ fetchIndex })).version, "new");
  assert.equal((await resolveApiIndex({ fetchIndex })).version, "new");
  assert.equal(fetches, 1);
  assert.equal(readJson<ApiDocsIndex>(cache(), API_CACHE_FILE)?.format, API_INDEX_FORMAT);
});
