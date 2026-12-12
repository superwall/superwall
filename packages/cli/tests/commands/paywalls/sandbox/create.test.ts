import assert from "node:assert/strict";
import { test } from "node:test";
import { helpLine, runLine } from "../../../helpers/command";

test("sandbox create has help", async () => {
  assert.match(await helpLine("sandbox create --help"), /sandbox create/);
});

test("sandbox create needs a superwall project", async () => {
  const result = await runLine("sandbox create --dir /nonexistent-superwall-project", { api: {} });
  assert.ok(result.said("error").length > 0);
  process.exitCode = 0;
});
