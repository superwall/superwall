import assert from "node:assert/strict";
import { test } from "node:test";
import { command as patch } from "@/commands/app-store-connect/api/patch";
import { fakeAscApi } from "../../../helpers/asc-proxy";
import { runCommand } from "../../../helpers/command";
import { useAscIndex } from "../../../helpers/asc-spec";

useAscIndex();

process.env.SW_ASC_REFRESH = "1";

test("takes the id of the body from the path", async () => {
  const { api, requests } = fakeAscApi({ "PATCH /v1/subscriptionGroups/G1": { data: { id: "G1" } } });
  await runCommand(patch, {
    api,
    args: { path: "/v1/subscriptionGroups/G1" },
    flags: { d: ["referenceName=Premium"] },
    json: true,
  });
  assert.deepEqual(requests.at(-1)?.body, {
    data: { type: "subscriptionGroups", id: "G1", attributes: { referenceName: "Premium" } },
  });
});

test("the reported to-one relationship PATCH sends the build as data, not as an attribute", async () => {
  const { api, requests } = fakeAscApi({ "PATCH /v1/appStoreVersions/V1/relationships/build": undefined });
  await runCommand(patch, {
    api,
    args: { path: "/v1/appStoreVersions/V1/relationships/build" },
    flags: { d: ["id=B1"] },
    json: true,
  });
  assert.deepEqual(requests.at(-1), {
    method: "PATCH",
    path: "/v2/organizations/7/app-store-connect/proxy/T1/v1/appStoreVersions/V1/relationships/build",
    body: { data: { type: "builds", id: "B1" } },
  });
});

test("a to-one linkage body spelled out with nested -d keys reaches Apple as written", async () => {
  const { api, requests } = fakeAscApi({ "PATCH /v1/appStoreVersions/V1/relationships/build": undefined });
  await runCommand(patch, {
    api,
    args: { path: "/v1/appStoreVersions/V1/relationships/build" },
    flags: { d: ["data[type]=builds", "data[id]=B1"] },
    json: true,
  });
  assert.deepEqual(requests.at(-1)?.body, { data: { type: "builds", id: "B1" } });
});

test("a relationship given as a {type, id} object sends that id", async () => {
  const { api, requests } = fakeAscApi({ "PATCH /v1/appStoreVersions/V1": { data: { id: "V1" } } });
  await runCommand(patch, {
    api,
    args: { path: "/v1/appStoreVersions/V1" },
    flags: { d: ['build:={"type":"builds","id":"B1"}'] },
    json: true,
  });
  assert.deepEqual(requests.at(-1)?.body, {
    data: { type: "appStoreVersions", id: "V1", relationships: { build: { data: { type: "builds", id: "B1" } } } },
  });
});
