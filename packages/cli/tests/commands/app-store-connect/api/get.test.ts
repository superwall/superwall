import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { command as get } from "@/commands/app-store-connect/api/get";
import { ApiError } from "@/core/api/client";
import { fakeAscApi } from "../../../helpers/asc-proxy";
import { useAscIndex } from "../../../helpers/asc-spec";
import { runCommand } from "../../../helpers/command";

useAscIndex();

afterEach(() => {
  process.exitCode = undefined;
});

test("sends a GET through the signed proxy for the organization's team", async () => {
  const { api, requests } = fakeAscApi({ "GET /v1/apps": { data: [{ id: "555" }] } });
  const result = await runCommand(get, { api, args: { path: "/v1/apps" }, json: true });
  assert.deepEqual(result.json, { data: [{ id: "555" }] });
  assert.equal(requests.at(-1)?.path, "/v2/organizations/7/app-store-connect/proxy/T1/v1/apps");
});

test("a path must start with a slash", async () => {
  const { api } = fakeAscApi();
  const result = await runCommand(get, { api, args: { path: "v1/apps" } });
  assert.deepEqual(result.said("error"), ['Path must start with "/", e.g. /v1/apps']);
  assert.equal(process.exitCode, 1);
});

const CSV = "Code,Expiration Date\nABCD1234,2027-01-01\n";

test("the offer-code values paths ask Apple for CSV and print it as sent", async () => {
  const { api, requests } = fakeAscApi({
    "GET /v1/subscriptionOfferCodeOneTimeUseCodes/X2/values": CSV,
  });
  const result = await runCommand(get, {
    api,
    args: { path: "/v1/subscriptionOfferCodeOneTimeUseCodes/X2/values" },
  });
  assert.deepEqual(result.said("report"), [CSV.trimEnd()]);
  assert.equal(requests.at(-1)?.headers?.accept, "text/csv");
});

test("under --json the CSV comes back wrapped with its content type", async () => {
  const { api } = fakeAscApi({ "GET /v1/inAppPurchaseOfferCodeOneTimeUseCodes/X1/values": CSV });
  const result = await runCommand(get, {
    api,
    args: { path: "/v1/inAppPurchaseOfferCodeOneTimeUseCodes/X1/values" },
    json: true,
  });
  assert.deepEqual(result.json, { content_type: "text/csv", body: CSV });
});

test("a JSON path still reads JSON and sends no accept of its own", async () => {
  const { api, requests } = fakeAscApi({ "GET /v1/apps": { data: [] } });
  await runCommand(get, { api, args: { path: "/v1/apps" }, json: true });
  assert.equal(requests.at(-1)?.headers, undefined);
});

test("the gzip report paths are refused before anything is sent", async () => {
  const { api, requests } = fakeAscApi();
  const result = await runCommand(get, { api, args: { path: "/v1/salesReports" } });
  assert.equal(process.exitCode, 1);
  assert.match(
    result.said("error")[0] ?? "",
    /answers application\/a-gzip, and `asc get` reads only JSON and text\. Nothing was sent\./,
  );
  assert.deepEqual(requests, []);
});

test("Apple refusing the CSV read is reported like any other Apple error", async () => {
  const { api } = fakeAscApi();
  api.getText = async () => {
    throw new ApiError(
      "GET /v2/organizations/7/app-store-connect/proxy/T1/v1/inAppPurchaseOfferCodeOneTimeUseCodes/X1/values",
      404,
      JSON.stringify({
        errors: [
          {
            status: "404",
            code: "NOT_FOUND",
            title: "Not found",
            detail: "There is no resource with id 'X1'.",
          },
        ],
      }),
    );
  };
  const result = await runCommand(get, {
    api,
    args: { path: "/v1/inAppPurchaseOfferCodeOneTimeUseCodes/X1/values" },
  });
  assert.equal(process.exitCode, 1);
  assert.match(
    result.said("error")[0] ?? "",
    /App Store Connect refused GET \/v1\/inAppPurchaseOfferCodeOneTimeUseCodes\/X1\/values \(404\)/,
  );
});
