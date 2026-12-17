import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { command as post } from "@/commands/app-store-connect/api/post";
import { fakeAscApi } from "../../../helpers/asc-proxy";
import { runCommand } from "../../../helpers/command";
import { useAscIndex } from "../../../helpers/asc-spec";

useAscIndex();

process.env.SW_ASC_REFRESH = "1";

afterEach(() => {
  process.exitCode = undefined;
});

test("builds the JSON:API body from -d fields and sends it", async () => {
  const { api, requests } = fakeAscApi({ "POST /v1/subscriptionGroups": { data: { id: "G1" } } });
  const result = await runCommand(post, {
    api,
    args: { path: "/v1/subscriptionGroups" },
    flags: { d: ["referenceName=Pro", "app=555"] },
    json: true,
  });
  assert.deepEqual(result.json, { data: { id: "G1" } });
  assert.deepEqual(requests.at(-1)?.body, {
    data: {
      type: "subscriptionGroups",
      attributes: { referenceName: "Pro" },
      relationships: { app: { data: { type: "apps", id: "555" } } },
    },
  });
});

const INLINE_VERSION = {
  type: "appCustomProductPageVersions",
  id: "${v1}",
  relationships: { appCustomProductPageLocalizations: { data: [{ type: "appCustomProductPageLocalizations", id: "${l1}" }] } },
};

test("flat -d fields with included:= send included at the top level, its relationships intact", async () => {
  const { api, requests } = fakeAscApi({ "POST /v1/appCustomProductPages": { data: { id: "P1" } } });
  const included = [INLINE_VERSION, { type: "appCustomProductPageLocalizations", id: "${l1}", attributes: { locale: "en-US" } }];
  await runCommand(post, {
    api,
    args: { path: "/v1/appCustomProductPages" },
    flags: {
      d: ["name=Spring", "app=1", 'appCustomProductPageVersions:=["${v1}"]', `included:=${JSON.stringify(included)}`],
      force: true,
    },
    json: true,
  });
  assert.deepEqual(requests.at(-1)?.body, {
    data: {
      type: "appCustomProductPages",
      attributes: { name: "Spring" },
      relationships: {
        app: { data: { type: "apps", id: "1" } },
        appCustomProductPageVersions: { data: [{ type: "appCustomProductPageVersions", id: "${v1}" }] },
      },
    },
    included,
  });
});

test("included[n] bracket keys land in the top-level included", async () => {
  const { api, requests } = fakeAscApi({ "POST /v1/appCustomProductPages": { data: { id: "P1" } } });
  await runCommand(post, {
    api,
    args: { path: "/v1/appCustomProductPages" },
    flags: {
      d: [
        "name=Spring",
        "app=1",
        "included[0][type]=appCustomProductPageVersions",
        "included[0][id]=${v1}",
        "included[0][relationships][appCustomProductPageLocalizations][data][0][type]=appCustomProductPageLocalizations",
        "included[0][relationships][appCustomProductPageLocalizations][data][0][id]=${l1}",
        "included[1][type]=appCustomProductPageLocalizations",
        "included[1][id]=${l1}",
      ],
    },
    json: true,
  });
  const body = requests.at(-1)?.body as { data: { attributes?: Record<string, unknown> }; included?: unknown };
  assert.deepEqual(body.data.attributes, { name: "Spring" });
  assert.deepEqual(body.included, [INLINE_VERSION, { type: "appCustomProductPageLocalizations", id: "${l1}" }]);
});

test("a body Apple's schema refuses is stopped, unless --force", async () => {
  const { api, requests } = fakeAscApi();
  const refused = await runCommand(post, { api, args: { path: "/v1/subscriptionGroups" }, flags: { d: ["app=555"] } });
  assert.equal(process.exitCode, 1);
  assert.match(refused.said("error")[0] ?? "", /^Invalid POST \/v1\/subscriptionGroups body:\n {2}• missing required attribute: referenceName/);
  assert.ok(!requests.some((request) => request.method === "POST"));

  process.exitCode = undefined;
  await runCommand(post, { api, args: { path: "/v1/subscriptionGroups" }, flags: { d: ["app=555"], force: true }, json: true });
  assert.equal(process.exitCode, undefined);
  assert.equal(requests.at(-1)?.method, "POST");
});

test("the reported to-many relationship POST lists the builds under data, named by relationship or by id", async () => {
  const { api, requests } = fakeAscApi();
  const path = "/v1/betaGroups/G1/relationships/builds";
  await runCommand(post, { api, args: { path }, flags: { d: ["builds=B1"] }, json: true });
  assert.deepEqual(requests.at(-1)?.body, { data: [{ type: "builds", id: "B1" }] });
  await runCommand(post, { api, args: { path }, flags: { d: ["id=B1", "id=B2"] }, json: true });
  assert.deepEqual(requests.at(-1)?.body, {
    data: [
      { type: "builds", id: "B1" },
      { type: "builds", id: "B2" },
    ],
  });
});

test("a -d the relationship doesn't take is stopped before it reaches Apple", async () => {
  const { api, requests } = fakeAscApi();
  const refused = await runCommand(post, {
    api,
    args: { path: "/v1/betaGroups/G1/relationships/builds" },
    flags: { d: ["build=B1"] },
  });
  assert.equal(process.exitCode, 1);
  assert.match(refused.said("error")[0] ?? "", /unknown field: "build" — pass the builds id as -d id=<builds id>/);
  assert.ok(!requests.some((request) => request.method === "POST"));
});

test("a linkage body spelled out with nested -d keys reaches Apple as written", async () => {
  const { api, requests } = fakeAscApi();
  const path = "/v1/betaGroups/G1/relationships/builds";
  await runCommand(post, {
    api,
    args: { path },
    flags: { d: ["data[0][type]=builds", "data[0][id]=B1", "data[1][type]=builds", "data[1][id]=B2"] },
    json: true,
  });
  assert.deepEqual(requests.at(-1)?.body, {
    data: [
      { type: "builds", id: "B1" },
      { type: "builds", id: "B2" },
    ],
  });
});

test("a list of ids with a member that isn't an id is stopped instead of half sent", async () => {
  const { api, requests } = fakeAscApi();
  const refused = await runCommand(post, {
    api,
    args: { path: "/v1/betaGroups/G1/relationships/builds" },
    flags: { d: ['id:=["B1",{"id":"B2"}]'] },
  });
  assert.equal(process.exitCode, 1);
  assert.match(refused.said("error")[0] ?? "", /data must be \[\{type: builds, id\}\]/);
  assert.ok(!requests.some((request) => request.method === "POST"));
  process.exitCode = undefined;
});

const OFFER_CODE_ATTRIBUTES = [
  "name=Winback",
  'customerEligibilities:=["EXPIRED"]',
  "offerEligibility=STACK_WITH_INTRO_OFFERS",
  "duration=ONE_MONTH",
  "offerMode=PAY_AS_YOU_GO",
  "numberOfPeriods:=1",
  "subscription=S1",
];

const OFFER_CODE_PRICE = {
  type: "subscriptionOfferCodePrices",
  id: "${p1}",
  relationships: {
    territory: { data: { type: "territories", id: "USA" } },
    subscriptionPricePoint: { data: { type: "subscriptionPricePoints", id: "PP1" } },
  },
};

test("the reported offer code POST sends a {type, id} price as its id, never [object Object]", async () => {
  const { api, requests } = fakeAscApi({ "POST /v1/subscriptionOfferCodes": { data: { id: "OC1" } } });
  await runCommand(post, {
    api,
    args: { path: "/v1/subscriptionOfferCodes" },
    flags: {
      d: [
        ...OFFER_CODE_ATTRIBUTES,
        'prices:=[{"type":"subscriptionOfferCodePrices","id":"${p1}"}]',
        `included:=${JSON.stringify([OFFER_CODE_PRICE])}`,
      ],
    },
    json: true,
  });
  assert.equal(process.exitCode, undefined);
  const body = requests.at(-1)?.body as { data: { relationships: Record<string, unknown> }; included: unknown };
  assert.deepEqual(body.data.relationships, {
    subscription: { data: { type: "subscriptions", id: "S1" } },
    prices: { data: [{ type: "subscriptionOfferCodePrices", id: "${p1}" }] },
  });
  assert.deepEqual(body.included, [OFFER_CODE_PRICE]);
});

test("a relationship value that isn't an id is refused before anything is sent, --force too", async () => {
  const { api, requests } = fakeAscApi();
  const refused = await runCommand(post, {
    api,
    args: { path: "/v1/subscriptionOfferCodes" },
    flags: { d: [...OFFER_CODE_ATTRIBUTES, 'prices:=[{"type":"subscriptionOfferCodePrices"}]'], force: true },
  });
  assert.equal(process.exitCode, 1);
  assert.match(refused.said("error")[0] ?? "", /^-d prices: \{"type":"subscriptionOfferCodePrices"\} has no id\./);
  assert.ok(!requests.some((request) => request.method === "POST"));
  process.exitCode = undefined;
});

test("a local price id with no included entry is stopped before Apple answers 409, in --dry-run too", async () => {
  const { api, requests } = fakeAscApi();
  for (const flags of [{}, { dryRun: true }]) {
    const refused = await runCommand(post, {
      api,
      args: { path: "/v1/subscriptionOfferCodes" },
      flags: { d: [...OFFER_CODE_ATTRIBUTES, 'prices:=["${p1}"]'], ...flags },
    });
    assert.equal(process.exitCode, 1);
    assert.match(
      refused.said("error")[0] ?? "",
      /^Invalid POST \/v1\/subscriptionOfferCodes body:\n {2}• prices → \$\{p1\} has no included subscriptionOfferCodePrices with that id/,
    );
    process.exitCode = undefined;
  }
  assert.ok(!requests.some((request) => request.method === "POST"));
});

test("an included entry pointing at another local id that isn't included is stopped", async () => {
  const { api, requests } = fakeAscApi();
  const price = { ...OFFER_CODE_PRICE, relationships: { ...OFFER_CODE_PRICE.relationships, territory: { data: { type: "territories", id: "${t1}" } } } };
  const refused = await runCommand(post, {
    api,
    args: { path: "/v1/subscriptionOfferCodes" },
    flags: { d: [...OFFER_CODE_ATTRIBUTES, 'prices:=["${p1}"]', `included:=${JSON.stringify([price])}`] },
  });
  assert.equal(process.exitCode, 1);
  assert.match(refused.said("error")[0] ?? "", /included\[0\]\.territory → \$\{t1\} has no included territories with that id/);
  assert.ok(!requests.some((request) => request.method === "POST"));
  process.exitCode = undefined;
});
