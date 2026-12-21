import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { command as submit } from "@/commands/app-store-connect/store/submit";
import { appleError, ascRoutes, link, one, page } from "../../../helpers/asc-proxy";
import { APP_BY_BUNDLE } from "../../../helpers/asc-store";
import { runCommand } from "../../../helpers/command";

afterEach(() => {
  process.exitCode = 0;
});

const ITEMS = "GET /v1/reviewSubmissions/RS0/items?include=appStoreVersion,subscriptionGroupVersion,subscriptionVersion,inAppPurchaseVersion&limit=200";
const OPEN = "GET /v1/reviewSubmissions?filter[app]=555&filter[state]=READY_FOR_REVIEW&filter[platform]=IOS&limit=1";
const VERSIONS = {
  "GET /v1/subscriptionGroups/201/versions": page([one("subscriptionGroupVersions", "GV1", { version: 1, state: "PREPARE_FOR_SUBMISSION" })]),
  "GET /v1/subscriptions/601/versions": page([one("subscriptionVersions", "V1", { version: 1, state: "PREPARE_FOR_SUBMISSION" })]),
  "GET /v2/inAppPurchases/701/versions": page([one("inAppPurchaseVersions", "IV1", { version: 1, state: "PREPARE_FOR_SUBMISSION" })]),
  "GET /v1/subscriptions/601?include=group": { data: one("subscriptions", "601", {}, { group: link("subscriptionGroups", "201") }) },
};
const APPROVED_GROUP = {
  "GET /v1/subscriptionGroups/201/versions": page([
    one("subscriptionGroupVersions", "GV0", { version: 1, state: "APPROVED" }),
    one("subscriptionGroupVersions", "GV1", { version: 2, state: "PREPARE_FOR_SUBMISSION" }),
  ]),
};

const item = (relationship: string, type: string, id: string, submission: string) => ({
  method: "POST",
  path: "/v1/reviewSubmissionItems",
  body: {
    data: { type: "reviewSubmissionItems", relationships: { reviewSubmission: link("reviewSubmissions", submission), [relationship]: link(type, id) } },
  },
});

test("opens a review submission, adds each item's latest version, then submits it", async () => {
  const { api, writes } = ascRoutes({
    [APP_BY_BUNDLE]: page([one("apps", "555")]),
    ...VERSIONS,
    [OPEN]: page([]),
    "POST /v1/reviewSubmissions": { data: one("reviewSubmissions", "RS1") },
    "POST /v1/reviewSubmissionItems": { data: one("reviewSubmissionItems", "I") },
    "PATCH /v1/reviewSubmissions/RS1": { data: one("reviewSubmissions", "RS1", { state: "WAITING_FOR_REVIEW" }) },
  });
  const result = await runCommand(submit, {
    api,
    flags: { ascApp: "com.acme.app", group: ["201"], subscription: ["601"], iap: ["701"] },
    json: true,
  });
  assert.deepEqual(writes(), [
    {
      method: "POST",
      path: "/v1/reviewSubmissions",
      body: { data: { type: "reviewSubmissions", attributes: { platform: "IOS" }, relationships: { app: link("apps", "555") } } },
    },
    item("subscriptionGroupVersion", "subscriptionGroupVersions", "GV1", "RS1"),
    item("subscriptionVersion", "subscriptionVersions", "V1", "RS1"),
    item("inAppPurchaseVersion", "inAppPurchaseVersions", "IV1", "RS1"),
    { method: "PATCH", path: "/v1/reviewSubmissions/RS1", body: { data: { type: "reviewSubmissions", id: "RS1", attributes: { submitted: true } } } },
  ]);
  const { reviewSubmission } = result.json as { reviewSubmission: unknown };
  assert.deepEqual(reviewSubmission, { id: "RS1", state: "WAITING_FOR_REVIEW", reused: false });
});

test("reuses the app's open submission", async () => {
  const { api, writes } = ascRoutes({
    ...VERSIONS,
    ...APPROVED_GROUP,
    [OPEN]: page([one("reviewSubmissions", "RS0", { state: "READY_FOR_REVIEW" })]),
    [ITEMS]: page([]),
    "POST /v1/reviewSubmissionItems": { data: one("reviewSubmissionItems", "I") },
    "PATCH /v1/reviewSubmissions/RS0": undefined,
  });
  const human = await runCommand(submit, { api, flags: { ascApp: "555", subscription: ["601"] } });
  assert.deepEqual(
    writes().map((request) => `${request.method} ${request.path}`),
    ["POST /v1/reviewSubmissionItems", "PATCH /v1/reviewSubmissions/RS0"],
  );
  assert.deepEqual(human.said("success"), ["Submitted 1 item for review"]);
});

test("a dry run plans the submission and sends nothing", async () => {
  const { api, writes } = ascRoutes({ ...VERSIONS, [OPEN]: page([]) });
  const result = await runCommand(submit, { api, flags: { ascApp: "555", iap: ["701"], dryRun: true }, json: true });
  assert.deepEqual(writes(), []);
  assert.deepEqual(
    (result.json as { requests: { method: string; path: string }[] }).requests.map((request) => `${request.method} ${request.path}`),
    [
      "GET /v2/inAppPurchases/701/versions",
      `${OPEN}`,
      "POST /v1/reviewSubmissions",
      "POST /v1/reviewSubmissionItems",
      "PATCH /v1/reviewSubmissions/${submission}",
    ],
  );
});

test("needs the app and something to submit, each with a version", async () => {
  const { api } = ascRoutes({ "GET /v1/subscriptions/602/versions": page([]), "POST /v1/reviewSubmissions": {}, [OPEN]: page([]), ...VERSIONS });
  const noApp = await runCommand(submit, { api, flags: { subscription: ["601"] } });
  assert.deepEqual(noApp.said("error"), ["Pass --asc-app <id|bundle id>: the App Store app to submit for."]);
  const nothing = await runCommand(submit, { api, flags: { ascApp: "555" } });
  assert.deepEqual(nothing.said("error"), ["Say what to submit: --subscription, --group or --iap <id>, each as often as needed."]);
  const noVersion = await runCommand(submit, { api, flags: { ascApp: "555", subscription: ["602"] } });
  assert.deepEqual(noVersion.said("error"), ["The subscription 602 has no version to submit."]);
  const unopened = await runCommand(submit, { api, flags: { ascApp: "555", subscription: ["601"] } });
  assert.deepEqual(unopened.said("error"), ["Apple opened no review submission."]);
});

test("adds the group version once, first, for subscriptions whose group has no approved version", async () => {
  const { api, writes } = ascRoutes({
    ...VERSIONS,
    "GET /v1/subscriptions/602/versions": page([one("subscriptionVersions", "V2", { version: 1, state: "PREPARE_FOR_SUBMISSION" })]),
    "GET /v1/subscriptions/602?include=group": { data: one("subscriptions", "602", {}, { group: link("subscriptionGroups", "201") }) },
    [OPEN]: page([]),
    "POST /v1/reviewSubmissions": { data: one("reviewSubmissions", "RS1") },
    "POST /v1/reviewSubmissionItems": { data: one("reviewSubmissionItems", "I") },
    "PATCH /v1/reviewSubmissions/RS1": { data: one("reviewSubmissions", "RS1", { state: "WAITING_FOR_REVIEW" }) },
  });
  const result = await runCommand(submit, { api, flags: { ascApp: "555", subscription: ["601", "602"] }, json: true });
  assert.deepEqual(writes().slice(1, -1), [
    item("subscriptionGroupVersion", "subscriptionGroupVersions", "GV1", "RS1"),
    item("subscriptionVersion", "subscriptionVersions", "V1", "RS1"),
    item("subscriptionVersion", "subscriptionVersions", "V2", "RS1"),
  ]);
  const { items } = result.json as { items: unknown[] };
  assert.deepEqual(items[0], {
    kind: "group",
    id: "201",
    version: { id: "GV1", version: 1, state: "PREPARE_FOR_SUBMISSION" },
    forSubscriptions: ["601", "602"],
  });
});

test("adds no group version when the group has an approved one or was passed with --group", async () => {
  const approved = ascRoutes({
    ...VERSIONS,
    ...APPROVED_GROUP,
    [OPEN]: page([]),
    "POST /v1/reviewSubmissions": { data: one("reviewSubmissions", "RS1") },
    "POST /v1/reviewSubmissionItems": { data: one("reviewSubmissionItems", "I") },
    "PATCH /v1/reviewSubmissions/RS1": undefined,
  });
  await runCommand(submit, { api: approved.api, flags: { ascApp: "555", subscription: ["601"] } });
  assert.deepEqual(approved.writes().slice(1, -1), [item("subscriptionVersion", "subscriptionVersions", "V1", "RS1")]);

  const passed = ascRoutes({
    ...VERSIONS,
    [OPEN]: page([]),
    "POST /v1/reviewSubmissions": { data: one("reviewSubmissions", "RS1") },
    "POST /v1/reviewSubmissionItems": { data: one("reviewSubmissionItems", "I") },
    "PATCH /v1/reviewSubmissions/RS1": undefined,
  });
  await runCommand(submit, { api: passed.api, flags: { ascApp: "555", group: ["201"], subscription: ["601"] } });
  assert.deepEqual(passed.writes().slice(1, -1), [
    item("subscriptionGroupVersion", "subscriptionGroupVersions", "GV1", "RS1"),
    item("subscriptionVersion", "subscriptionVersions", "V1", "RS1"),
  ]);
  assert.equal(passed.sent.filter((request) => request.path === "/v1/subscriptionGroups/201/versions").length, 1);
});

test("stops before opening a submission when the group has no version it can submit", async () => {
  const empty = ascRoutes({ ...VERSIONS, "GET /v1/subscriptionGroups/201/versions": page([]) });
  const none = await runCommand(submit, { api: empty.api, flags: { ascApp: "555", subscription: ["601"] } });
  assert.deepEqual(none.said("error"), [
    "Subscription group 201 (of subscription 601) has no approved version and no version to submit. Add its localization first: asc localizations add --group 201 --locale en-US --name <name>.",
  ]);
  assert.deepEqual(empty.writes(), []);

  const inReview = ascRoutes({
    ...VERSIONS,
    "GET /v1/subscriptionGroups/201/versions": page([one("subscriptionGroupVersions", "GV1", { version: 1, state: "WAITING_FOR_REVIEW" })]),
  });
  const waiting = await runCommand(submit, { api: inReview.api, flags: { ascApp: "555", subscription: ["601"] } });
  assert.deepEqual(waiting.said("error"), [
    "Subscription group 201 (of subscription 601) has no approved version, and its latest version GV1 is WAITING_FOR_REVIEW, so it can't be submitted now.",
  ]);
  assert.deepEqual(inReview.writes(), []);

  const orphan = ascRoutes({ ...VERSIONS, "GET /v1/subscriptions/601?include=group": { data: one("subscriptions", "601") } });
  const noGroup = await runCommand(submit, { api: orphan.api, flags: { ascApp: "555", subscription: ["601"] } });
  assert.deepEqual(noGroup.said("error"), ["Apple named no subscription group for subscription 601."]);
});

test("a dry run skips the group lookup for a subscription it has yet to create", async () => {
  const { api } = ascRoutes({ [OPEN]: page([]) });
  const result = await runCommand(submit, { api, flags: { ascApp: "555", subscription: ["${subscription}"], dryRun: true }, json: true });
  assert.deepEqual(
    (result.json as { requests: { method: string; path: string }[] }).requests.map((request) => `${request.method} ${request.path}`),
    [
      "GET /v1/subscriptions/${subscription}/versions",
      `${OPEN}`,
      "POST /v1/reviewSubmissions",
      "POST /v1/reviewSubmissionItems",
      "PATCH /v1/reviewSubmissions/${submission}",
    ],
  );
});

test("a retry into the open submission posts only the items it is missing", async () => {
  const { api, writes } = ascRoutes({
    ...VERSIONS,
    [OPEN]: page([one("reviewSubmissions", "RS0", { state: "READY_FOR_REVIEW" })]),
    [ITEMS]: page([
      one(
        "reviewSubmissionItems",
        "I1",
        { state: "READY_FOR_REVIEW" },
        { appStoreVersion: { data: null }, subscriptionGroupVersion: { data: null }, subscriptionVersion: link("subscriptionVersions", "V1"), inAppPurchaseVersion: { data: null } },
      ),
      one("reviewSubmissionItems", "I0", { state: "REMOVED" }, { subscriptionGroupVersion: link("subscriptionGroupVersions", "GV1") }),
    ]),
    "POST /v1/reviewSubmissionItems": { data: one("reviewSubmissionItems", "I") },
    "PATCH /v1/reviewSubmissions/RS0": { data: one("reviewSubmissions", "RS0", { state: "WAITING_FOR_REVIEW" }) },
  });
  const result = await runCommand(submit, { api, flags: { ascApp: "555", subscription: ["601"] }, json: true });
  assert.deepEqual(writes(), [
    item("subscriptionGroupVersion", "subscriptionGroupVersions", "GV1", "RS0"),
    { method: "PATCH", path: "/v1/reviewSubmissions/RS0", body: { data: { type: "reviewSubmissions", id: "RS0", attributes: { submitted: true } } } },
  ]);
  const { reviewSubmission } = result.json as { reviewSubmission: unknown };
  assert.deepEqual(reviewSubmission, {
    id: "RS0",
    state: "WAITING_FOR_REVIEW",
    reused: true,
    kept: [{ relationship: "subscriptionVersion", type: "subscriptionVersions", id: "V1" }],
  });
});

test("fails when it can't read the open submission's items, and posts nothing", async () => {
    const { api, writes } = ascRoutes({
    [ITEMS]: appleError(ITEMS, 500, "UNEXPECTED_ERROR", "An unexpected error occurred on the server side."),
    ...VERSIONS,
    ...APPROVED_GROUP,
    [OPEN]: page([one("reviewSubmissions", "RS0", { state: "READY_FOR_REVIEW" })]),
    "POST /v1/reviewSubmissionItems": { data: one("reviewSubmissionItems", "I") },
  });
  const result = await runCommand(submit, { api, flags: { ascApp: "555", subscription: ["601"] } });
  assert.equal(result.said("error").length, 1);
  assert.match(result.said("error")[0] ?? "", /unexpected error/);
  assert.deepEqual(writes(), []);
});

test("a retry stops before posting anything when Apple returns an item without its linkage", async () => {
  const { api, writes } = ascRoutes({
    ...VERSIONS,
    ...APPROVED_GROUP,
    [OPEN]: page([one("reviewSubmissions", "RS0", { state: "READY_FOR_REVIEW" })]),
    [ITEMS]: page([
      one(
        "reviewSubmissionItems",
        "I1",
        { state: "READY_FOR_REVIEW" },
        { subscriptionVersion: { links: { related: "https://api.appstoreconnect.apple.com/v1/reviewSubmissionItems/I1/subscriptionVersion" } } },
      ),
    ]),
    "POST /v1/reviewSubmissionItems": { data: one("reviewSubmissionItems", "I") },
    "PATCH /v1/reviewSubmissions/RS0": { data: one("reviewSubmissions", "RS0", { state: "WAITING_FOR_REVIEW" }) },
  });
  const result = await runCommand(submit, { api, flags: { ascApp: "555", subscription: ["601"] } });
  assert.deepEqual(result.said("error"), [
    "Apple didn't say what item I1 of review submission RS0 holds, so nothing was added. Check the submission in App Store Connect, then run this again.",
  ]);
  assert.deepEqual(writes(), []);
});
