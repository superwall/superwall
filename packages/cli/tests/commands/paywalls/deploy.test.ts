import assert from "node:assert/strict";
import { test } from "node:test";
import { helpLine, runLine } from "../../helpers/command";

test("deploy has help naming its flags", async () => {
  const help = await helpLine("deploy --help");
  assert.match(help, /--dry-run/);
  assert.match(help, /--sandbox/);
});

test("deploy needs a superwall project", async () => {
  const result = await runLine("deploy --dir /nonexistent-superwall-project --yes", { api: {} });
  assert.ok(result.said("error").length > 0);
  process.exitCode = 0;
});
