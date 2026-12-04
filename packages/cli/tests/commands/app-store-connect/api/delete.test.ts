import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { command as remove } from "@/commands/app-store-connect/api/delete";
import { ascRoutes, fakeAscApi } from "../../../helpers/asc-proxy";
import { runCommand } from "../../../helpers/command";
import { useAscIndex } from "../../../helpers/asc-spec";

useAscIndex();

process.env.SW_ASC_REFRESH = "1";

afterEach(() => {
  process.exitCode = undefined;
});

test("sends a DELETE through the signed proxy for the team it's given", async () => {
  const { api, requests } = fakeAscApi({ "DELETE /v1/subscriptionGroups/G1": {} });
  await runCommand(remove, { api, args: { path: "/v1/subscriptionGroups/G1" }, flags: { team: "T9" }, json: true });
  assert.deepEqual(requests.at(-1), {
    method: "DELETE",
    path: "/v2/organizations/7/app-store-connect/proxy/T9/v1/subscriptionGroups/G1",
  });
});

test("a DELETE Apple answers with no content prints ok as JSON", async () => {
  const { api } = ascRoutes({ "DELETE /v1/subscriptionGroups/G1": undefined });
  const result = await runCommand(remove, { api, args: { path: "/v1/subscriptionGroups/G1" }, json: true });
  assert.deepEqual(result.json, { ok: true });
});

const BUILDS = "/v1/betaGroups/G1/relationships/builds";

test("removes builds from a beta group with a to-many linkage body", async () => {
  const { api, requests } = fakeAscApi();
  await runCommand(remove, { api, args: { path: BUILDS }, flags: { d: ["id=B1", "id=B2"] }, json: true });
  assert.deepEqual(requests.at(-1), {
    method: "DELETE",
    path: `/v2/organizations/7/app-store-connect/proxy/T1${BUILDS}`,
    body: {
      data: [
        { type: "builds", id: "B1" },
        { type: "builds", id: "B2" },
      ],
    },
  });
});

test("--dry-run prints the linkage body a relationship DELETE would send", async () => {
  const { api, requests } = fakeAscApi();
  const result = await runCommand(remove, { api, args: { path: BUILDS }, flags: { d: ["builds=B1"], dryRun: true }, json: true });
  assert.deepEqual(result.json, {
    dryRun: true,
    requests: [{ method: "DELETE", path: BUILDS, body: { data: [{ type: "builds", id: "B1" }] } }],
  });
  assert.ok(!requests.some((request) => request.method === "DELETE"));
});

test("a relationship DELETE without ids is stopped, unless --force", async () => {
  const { api, requests } = fakeAscApi();
  const refused = await runCommand(remove, { api, args: { path: BUILDS } });
  assert.equal(process.exitCode, 1);
  assert.match(refused.said("error")[0] ?? "", /missing data: pass the builds id as -d id=<builds id>/);
  assert.ok(!requests.some((request) => request.method === "DELETE"));

  process.exitCode = undefined;
  await runCommand(remove, { api, args: { path: BUILDS }, flags: { force: true }, json: true });
  assert.deepEqual(requests.at(-1), { method: "DELETE", path: `/v2/organizations/7/app-store-connect/proxy/T1${BUILDS}` });
});
