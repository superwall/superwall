import assert from "node:assert/strict";
import { test } from "node:test";
import { helpLine, runLine } from "../../../helpers/command";

test("sandbox list has help", async () => {
  assert.match(await helpLine("sandbox list --help"), /sandbox list/);
});

test("sandbox list needs a superwall project", async () => {
  const result = await runLine("sandbox list --dir /nonexistent-superwall-project", { api: {} });
  assert.ok(result.said("error").length > 0);
  process.exitCode = 0;
});
