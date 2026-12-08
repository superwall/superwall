import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { helpLine, runLine } from "../../helpers/command";
import { restoreFetch, useFetch } from "../../helpers/fetch";
import { fakeResourceApi, op, writeApiIndex, type ApiCall } from "../../helpers/resources";

beforeEach(() => {
  useFetch([]);
  writeApiIndex([
    op("GET", "/v2/campaigns/{id}"),
    op("PUT", "/v2/campaigns/{id}/audiences/{audience_id}/weights", {
      body: [{ name: "weights", type: "object", required: true, description: "Variant id to percentage" }],
    }),
    op("POST", "/v2/campaigns/{id}/archive"),
    op("PATCH", "/v2/campaigns/{id}/placements/{placement_id}", {
      body: [{ name: "event_name", type: "string", required: false, description: "Event name" }],
    }),
    op("DELETE", "/v2/campaigns/{id}/placements/{placement_id}"),
  ]);
});

afterEach(() => {
  restoreFetch();
  process.exitCode = 0;
});

test("a bare campaign id is a get of that campaign", async () => {
  const calls: ApiCall[] = [];
  const campaign = { id: 9081, name: "Onboarding", audiences: [] };

  const result = await runLine("campaigns 9081 --json", { api: fakeResourceApi(calls, { "GET /v2/campaigns/9081": campaign }) });

  assert.deepEqual(calls, [{ method: "GET", path: "/v2/campaigns/9081" }]);
  assert.deepEqual(result.json, campaign);
});

test("an audience's readout takes the campaign and the audience as positionals", async () => {
  const calls: ApiCall[] = [];
  const readout = { variants: [{ id: 1, conversion: 0.12 }] };
  const api = fakeResourceApi(calls, { "GET /v2/campaigns/9081/audiences/3/readout": readout });

  const result = await runLine("campaigns audiences readout 9081 3 --json", { api });

  assert.deepEqual(calls, [{ method: "GET", path: "/v2/campaigns/9081/audiences/3/readout" }]);
  assert.deepEqual(result.json, readout);
});

test("variant weights send a typed JSON body, and a placement update a typed field", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls);

  await runLine('campaigns variants weights 9081 3 --weights {"11":60,"12":40} --json', { api });
  await runLine("campaigns placements update 9081 77 --event-name paywall_open --json", { api });

  assert.deepEqual(calls, [
    { method: "PUT", path: "/v2/campaigns/9081/audiences/3/weights", body: { weights: { 11: 60, 12: 40 } } },
    { method: "PATCH", path: "/v2/campaigns/9081/placements/77", body: { event_name: "paywall_open" } },
  ]);
});

test("archiving a campaign needs --yes outside a terminal, then says it's done", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "POST /v2/campaigns/9081/archive": { id: 9081, archived: true } });

  const refused = await runLine("campaigns archive 9081 --json", { api });
  assert.match((refused.json as { error: { message: string } }).error.message, /Archive it: POST \/v2\/campaigns\/9081\/archive/);
  assert.deepEqual(calls, []);

  const done = await runLine("campaigns archive 9081 --yes", { api });
  assert.deepEqual(calls, [{ method: "POST", path: "/v2/campaigns/9081/archive", body: {} }]);
  assert.deepEqual(done.said("success"), ["Archive it — done"]);
});

test("too few ids for a nested operation says its usage, and an unknown nested one what it takes", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls);

  const short = await runLine("campaigns audiences readout 9081 --json", { api });
  assert.match(
    (short.json as { error: { message: string } }).error.message,
    /Usage: superwall campaigns audiences readout <campaign> <audience>/,
  );
  const unknown = await runLine("campaigns variants pause 1 2 --json", { api });
  assert.match(
    (unknown.json as { error: { message: string } }).error.message,
    /campaigns variants has no "pause"\. It takes: create, update, delete, weights\./,
  );
  assert.deepEqual(calls, []);
});

test("campaigns --help lists every nested resource, and a nested resource's help its operations", async () => {
  const help = await helpLine("campaigns --help");
  for (const section of ["campaigns placements", "campaigns audiences", "campaigns variants"]) {
    assert.ok(help.includes(section), section);
  }
  assert.match(help, /campaigns audiences readout <campaign> <audience>/);

  const nested = await helpLine("campaigns audiences --help");
  assert.match(nested, /Who a campaign targets, in order/);
  assert.match(nested, /purchasers +<campaign> <audience> +Users who bought after seeing it/);

  const weights = await helpLine("campaigns variants weights --help");
  assert.match(weights, /--weights <object> +required Variant id to percentage/);
  assert.match(weights, /--dry-run/);
});

test("campaigns create --help says the new audience is a holdout until a treatment gets traffic", async () => {
  const help = await helpLine("campaigns create --help");
  assert.match(help, /only variant is a holdout at 100%/);
  assert.match(help, /campaigns variants create <campaign> <audience> --type treatment --paywall <paywall>/);
  assert.match(help, /--paywall <id> +The paywall its audience shows to 100% of users; without it, a 100% holdout/);
});


const CAMPAIGN = {
  id: 120052,
  placements: [
    { id: 157849, event_name: "gift_last_chance" },
    { id: 157850, event_name: "onboarding" },
  ],
};

test("placements delete resolves an event name to its id before the dry run", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/campaigns/120052": CAMPAIGN });

  const result = await runLine("campaigns placements delete 120052 gift_last_chance --dry-run --json", { api });

  assert.deepEqual(calls, [{ method: "GET", path: "/v2/campaigns/120052" }]);
  assert.deepEqual(result.json, { method: "DELETE", path: "/v2/campaigns/120052/placements/157849" });
});

test("placements delete asks with the resolved id, then deletes it with --yes", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/campaigns/120052": CAMPAIGN });

  const refused = await runLine("campaigns placements delete 120052 gift_last_chance --json", { api });
  assert.match(
    (refused.json as { error: { message: string } }).error.message,
    /DELETE \/v2\/campaigns\/120052\/placements\/157849/,
  );
  assert.deepEqual(calls, [{ method: "GET", path: "/v2/campaigns/120052" }]);

  calls.length = 0;
  await runLine("campaigns placements delete 120052 gift_last_chance --yes --json", { api });
  assert.deepEqual(calls, [
    { method: "GET", path: "/v2/campaigns/120052" },
    { method: "DELETE", path: "/v2/campaigns/120052/placements/157849" },
  ]);
});

test("placements update resolves an event name the same way", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/campaigns/120052": CAMPAIGN });

  await runLine("campaigns placements update 120052 onboarding --event-name welcome --yes --json", { api });

  assert.deepEqual(calls, [
    { method: "GET", path: "/v2/campaigns/120052" },
    { method: "PATCH", path: "/v2/campaigns/120052/placements/157850", body: { event_name: "welcome" } },
  ]);
});

test("an event name the campaign doesn't have is refused before any write, listing its placements", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/campaigns/120052": CAMPAIGN });

  const result = await runLine("campaigns placements delete 120052 gift_first_chance --yes --json", { api });

  assert.equal(
    (result.json as { error: { message: string } }).error.message,
    'Campaign 120052 has no placement "gift_first_chance". Its placements: gift_last_chance (157849), onboarding (157850).',
  );
  assert.deepEqual(calls, [{ method: "GET", path: "/v2/campaigns/120052" }]);
});

test("a campaign without placements says so when the event name isn't found", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/campaigns/120052": { id: 120052, placements: [] } });

  const result = await runLine("campaigns placements delete 120052 gift_last_chance --yes --json", { api });

  assert.equal(
    (result.json as { error: { message: string } }).error.message,
    'Campaign 120052 has no placement "gift_last_chance". It has no placements.',
  );
  assert.deepEqual(calls, [{ method: "GET", path: "/v2/campaigns/120052" }]);
});

test("a numeric placement id is sent as it is, with no lookup", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/campaigns/120052": CAMPAIGN });

  await runLine("campaigns placements delete 120052 157849 --yes --json", { api });

  assert.deepEqual(calls, [{ method: "DELETE", path: "/v2/campaigns/120052/placements/157849" }]);
});

test("placements delete and update --help say the placement is an id or an event name", async () => {
  for (const name of ["delete", "update"]) {
    const help = await helpLine(`campaigns placements ${name} --help`);
    assert.match(help, /<placement> +The placement's id or event name, as `campaigns get` lists them/, name);
  }
});
