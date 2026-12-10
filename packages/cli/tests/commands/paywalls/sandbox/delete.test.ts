import assert from "node:assert/strict";
import { test } from "node:test";
import { helpLine, runLine } from "../../../helpers/command";

test("sandbox delete has help", async () => {
  assert.match(await helpLine("sandbox delete --help"), /sandbox delete/);
});

test("sandbox delete needs a superwall project", async () => {
  const result = await runLine("sandbox delete --dir /nonexistent-superwall-project", { api: {} });
  assert.ok(result.said("error").length > 0);
  process.exitCode = 0;
});
