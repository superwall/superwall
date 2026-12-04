import assert from "node:assert/strict";
import { test } from "node:test";
import { changedFields, sameValue } from "@/core/main/paywall-file";

test("sameValue compares JSON, ignoring key order, with an absent value as null", () => {
  assert.equal(sameValue({ a: 1, b: [{ x: 1, y: 2 }] }, { b: [{ y: 2, x: 1 }], a: 1 }), true);
  assert.equal(sameValue(undefined, null), true);
  assert.equal(sameValue([1, 2], [2, 1]), false);
  assert.equal(sameValue("1", 1), false);
});

test("changedFields leaves out fields a flag sets and fields that already match", () => {
  const file = { fields: { name: "A", notes: null, feature_gating: "gated" } };
  assert.deepEqual(changedFields(file, { name: "B", feature_gating: "non_gated" }, new Set(["feature_gating"])), [
    ["name", "A"],
  ]);
});
