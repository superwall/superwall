import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { helpLine, runLine } from "../../helpers/command";
import { restoreFetch, useFetch } from "../../helpers/fetch";
import { fakeResourceApi, op, writeApiIndex, type ApiCall } from "../../helpers/resources";
import { describeSkipped } from "@/core/main/storekit";

beforeEach(() => {
  useFetch([]);
  writeApiIndex([
    op("GET", "/v2/products/{id}"),
    op("PATCH", "/v2/products/{id}", {
      body: [
        { name: "name", type: "string", required: false, description: "Display name" },
        { name: "subscription", type: "object | null", required: false },
        { name: "price", type: "object | null", required: false },
      ],
    }),
    op("DELETE", "/v2/products/{id}"),
    op("GET", "/v2/products/{id}/delete-impact", { description: "Campaigns and paywalls that use it." }),
  ]);
});

afterEach(() => {
  restoreFetch();
  process.exitCode = 0;
});

test("products list --project reads that project's products", async () => {
  const calls: ApiCall[] = [];
  const rows = [
    { id: "p1", identifier: "pro_monthly" },
    { id: "p2", identifier: "pro_yearly" },
  ];
  const api = fakeResourceApi(calls, { "LIST /v2/products?project_id=282": rows });

  const result = await runLine("products list --project 282 --search yearly --json", { api });

  assert.deepEqual(calls, [{ method: "LIST", path: "/v2/products?project_id=282" }]);
  assert.deepEqual(result.json, [{ id: "p2", identifier: "pro_yearly" }]);
});

test("updating a product types each field from the API reference", async () => {
  const calls: ApiCall[] = [];

  await runLine("products update 12 --name Pro --yes --json", { api: fakeResourceApi(calls) });

  assert.deepEqual(calls, [{ method: "PATCH", path: "/v2/products/12", body: { name: "Pro" } }]);
});

const YEARLY = {
  id: "12",
  subscription: { period: "year", period_count: 1, trial_period_days: null, introductory_offer: { type: "free_trial" } },
};

test("products update --trial-days merges into the product's current subscription", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/products/12": YEARLY });

  await runLine("products update 12 --trial-days 3 --name Pro --yes --json", { api });

  assert.deepEqual(calls, [
    { method: "GET", path: "/v2/products/12" },
    {
      method: "PATCH",
      path: "/v2/products/12",
      body: { name: "Pro", subscription: { period: "year", period_count: 1, trial_period_days: 3 } },
    },
  ]);
});

test("products update --period and --period-count replace those parts of the subscription", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/products/12": YEARLY });

  await runLine("products update 12 --period month --period-count 3 --yes --json", { api });

  assert.deepEqual(calls.at(-1), {
    method: "PATCH",
    path: "/v2/products/12",
    body: { subscription: { period: "month", period_count: 3 } },
  });
});

test("products update --trial-days on a one-time product asks for --period", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/products/12": { id: "12", subscription: null } });

  const result = await runLine("products update 12 --trial-days 3 --yes --json", { api });

  assert.equal(
    (result.json as { error: { message: string } }).error.message,
    "Product 12 is a one-time purchase, so --trial-days needs --period to make it a subscription.",
  );
  assert.deepEqual(calls, [{ method: "GET", path: "/v2/products/12" }]);
});

test("products update --period turns a one-time product into a subscription", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/products/12": { id: "12", subscription: null } });

  await runLine("products update 12 --period week --trial-days 3 --yes --json", { api });

  assert.deepEqual(calls.at(-1), {
    method: "PATCH",
    path: "/v2/products/12",
    body: { subscription: { period_count: 1, period: "week", trial_period_days: 3 } },
  });
});

test("products update refuses --subscription together with --trial-days", async () => {
  const calls: ApiCall[] = [];

  const result = await runLine(`products update 12 --subscription {"period":"year"} --trial-days 3 --yes --json`, {
    api: fakeResourceApi(calls),
  });

  assert.equal(
    (result.json as { error: { message: string } }).error.message,
    "Pass --subscription or --trial-days, not both.",
  );
  assert.deepEqual(calls, []);
});

test("products update refuses a trial that isn't a whole number of days", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/products/12": YEARLY });

  const result = await runLine("products update 12 --trial-days 2.5 --yes --json", { api });

  assert.equal(
    (result.json as { error: { message: string } }).error.message,
    '--trial-days is a whole number of at least 0, not "2.5".',
  );
  assert.equal(calls.some((call) => call.method === "PATCH"), false);
});

test("products update --trial-days --dry-run reads the product and prints the PATCH", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/products/12": YEARLY });

  const result = await runLine("products update 12 --trial-days 7 --dry-run --json", { api });

  assert.deepEqual(calls, [{ method: "GET", path: "/v2/products/12" }]);
  assert.deepEqual(result.json, {
    method: "PATCH",
    path: "/v2/products/12",
    body: { subscription: { period: "year", period_count: 1, trial_period_days: 7 } },
  });
});

test("products update --subscription sends the JSON as an object, not a string", async () => {
  const calls: ApiCall[] = [];

  await runLine(
    `products update 692527 --subscription {"period":"year","period_count":1,"trial_period_days":3} --yes --json`,
    { api: fakeResourceApi(calls) },
  );

  assert.deepEqual(calls, [
    {
      method: "PATCH",
      path: "/v2/products/692527",
      body: { subscription: { period: "year", period_count: 1, trial_period_days: 3 } },
    },
  ]);
});

test("deleting a product needs --yes outside a terminal, and its impact can be read first", async () => {
  const calls: ApiCall[] = [];
  const impact = { campaigns: [{ id: "c1", name: "Onboarding" }] };
  const api = fakeResourceApi(calls, { "GET /v2/products/12/delete-impact": impact });

  const shown = await runLine("products impact 12 --json", { api });
  assert.deepEqual(shown.json, impact);
  const refused = await runLine("products delete 12 --json", { api });
  assert.match((refused.json as { error: { message: string } }).error.message, /Delete a product: DELETE \/v2\/products\/12/);
  await runLine("products delete 12 --yes --json", { api });

  assert.deepEqual(calls, [
    { method: "GET", path: "/v2/products/12/delete-impact" },
    { method: "DELETE", path: "/v2/products/12" },
  ]);
});

test("a product id is required where the path needs one", async () => {
  const result = await runLine("products impact --json", { api: fakeResourceApi([]) });

  assert.match((result.json as { error: { message: string } }).error.message, /Usage: superwall products impact <product>/);
});

test("products --help lists create's flags, and impact --help the API's description", async () => {
  const help = await helpLine("products create --help");
  assert.match(help, /--identifier <id> +The store product ID/);
  assert.match(help, /--period <p> +day \| week \| month \| year/);

  const impact = await helpLine("products impact --help");
  assert.match(impact, /Campaigns and paywalls that use it\./);
  assert.match(impact, /<product> +The product's id/);

  const page = await helpLine("products --help");
  assert.match(page, /storekit +Write a StoreKit configuration file for Xcode/);

  const storekit = await helpLine("products storekit --help");
  assert.match(storekit, /--consumable <identifier> +A one-time product to write as Consumable \(repeatable\)/);
});

test("products storekit --consumable, given twice, writes both packs as Consumable", async () => {
  const calls: ApiCall[] = [];
  const once = (identifier: string) => ({ id: identifier, identifier, store: "app_store", price: { amount: 99, currency: "USD" } });
  const api = fakeResourceApi(calls, {
    "LIST /v2/products?project_id=282": [once("coins_100"), once("coins_500"), once("lifetime")],
  });
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sw-storekit-")), "Coins.storekit");

  const result = await runLine(
    `products storekit --project 282 --out ${out} --consumable coins_100 --consumable coins_500 --json`,
    { api },
  );

  const file = JSON.parse(fs.readFileSync(out, "utf8")) as { products: Array<{ productID: string; type: string }> };
  assert.deepEqual(
    file.products.map((product) => [product.productID, product.type]),
    [["coins_100", "Consumable"], ["coins_500", "Consumable"], ["lifetime", "NonConsumable"]],
  );
  assert.deepEqual(result.json, { path: out, products: 3, skipped: [], consumables: ["coins_100", "coins_500"] });
});

test("the command storekit prints for a product with no price sends the price as an object", async () => {
  const calls: ApiCall[] = [];
  const hint = describeSkipped([{ id: "n1", identifier: "pro_monthly", reason: "no_price" }]).find((line) =>
    line.startsWith("Price "),
  );
  const command = hint?.match(/`superwall (products update [^`]+)`/)?.[1];
  assert.ok(command, `no command in ${hint}`);

  await runLine(`${command.replace("<amount>", "3.99")} --yes --json`, { api: fakeResourceApi(calls) });

  assert.deepEqual(calls, [{ method: "PATCH", path: "/v2/products/n1", body: { price: { amount: 399, currency: "USD" } } }]);
});

const errorOf = (result: { json?: unknown }) => (result.json as { error: { message: string } }).error.message;

test("products update --price sends the amount in minor units with USD", async () => {
  const calls: ApiCall[] = [];

  await runLine("products update 12 --price 19.99 --yes --json", { api: fakeResourceApi(calls) });

  assert.deepEqual(calls, [{ method: "PATCH", path: "/v2/products/12", body: { price: { amount: 1999, currency: "USD" } } }]);
});

test("products update --currency converts by that currency's decimals", async () => {
  const calls: ApiCall[] = [];

  await runLine("products update 12 --price 9.5 --currency eur --yes --json", { api: fakeResourceApi(calls) });
  await runLine("products update 12 --price 1200 --currency JPY --yes --json", { api: fakeResourceApi(calls) });

  assert.deepEqual(
    calls.map((call) => call.body),
    [{ price: { amount: 950, currency: "EUR" } }, { price: { amount: 1200, currency: "JPY" } }],
  );
});

test("products update refuses a bad --price or --currency before any request", async () => {
  const cases: [string, string][] = [
    ["--price abc", '--price is an amount in USD, such as 9.99, not "abc".'],
    ["--price 19.999", "--price 19.999 has more decimals than USD allows (2)."],
    ["--price 9.99 --currency NOPE", '--currency is an ISO 4217 code, such as USD, not "NOPE".'],
    ["--currency EUR --name Pro", "--currency goes with a plain --price amount, such as --price 9.99 --currency EUR."],
    [`--price {"amount":999,"currency":"USD"} --currency EUR`, "--currency goes with a plain --price amount, such as --price 9.99 --currency EUR."],
  ];
  for (const [flags, message] of cases) {
    const calls: ApiCall[] = [];
    const result = await runLine(`products update 12 ${flags} --yes --json`, { api: fakeResourceApi(calls) });
    assert.equal(errorOf(result), message, flags);
    assert.deepEqual(calls, [], flags);
  }
});

test("products update still sends a JSON --price object and --price null as they are", async () => {
  const calls: ApiCall[] = [];

  await runLine(`products update 12 --price {"amount":1999,"currency":"GBP"} --yes --json`, { api: fakeResourceApi(calls) });
  await runLine("products update 12 --price null --yes --json", { api: fakeResourceApi(calls) });

  assert.deepEqual(
    calls.map((call) => call.body),
    [{ price: { amount: 1999, currency: "GBP" } }, { price: null }],
  );
});

test("products update --price --dry-run prints the converted body, alongside --trial-days", async () => {
  const calls: ApiCall[] = [];
  const api = fakeResourceApi(calls, { "GET /v2/products/12": YEARLY });

  const result = await runLine("products update 12 --price 19.99 --trial-days 7 --dry-run --json", { api });

  assert.deepEqual(calls, [{ method: "GET", path: "/v2/products/12" }]);
  assert.deepEqual(result.json, {
    method: "PATCH",
    path: "/v2/products/12",
    body: {
      price: { amount: 1999, currency: "USD" },
      subscription: { period: "year", period_count: 1, trial_period_days: 7 },
    },
  });
});

test("products update --help lists --price and --currency once, in place of the API's price object", async () => {
  const help = await helpLine("products update --help");

  assert.equal(help.match(/--price\b(?!-)/g)?.length, 2);
  assert.doesNotMatch(help, /--price <object>/);
  assert.match(help, /--name <string> +Display name/);

  assert.match(help, /--price <amount> +Price in the currency's main unit/);
  assert.match(help, /--currency <code> +ISO currency of --price, default USD/);
});
