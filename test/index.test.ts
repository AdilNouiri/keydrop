import assert from "node:assert/strict";
import { test } from "node:test";
import { joinParts } from "../src/index.ts";

test("joinParts drops the empty parts and trims the others", () => {
  assert.equal(joinParts(["  a", "", " b "]), "a b");
  assert.equal(joinParts(["a", "b"], ", "), "a, b");
  assert.equal(joinParts([" ", ""]), "");
});
