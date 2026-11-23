import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DirectDateSelectionError, projectDirectV2DateSelection, resolveDirectDateSelection,
} from "../dist/operations/direct-date-selection.js";

const bytes = readFileSync(new URL("./fixtures/direct-date-selection-native-v1.json", import.meta.url));
assert.equal(createHash("sha256").update(bytes).digest("hex"),
  "d20597c87bfe0149a8422b0e8cca6d676832182b1a318d25f10dc7ea7cac1a87");
for (const row of JSON.parse(bytes)) {
  test("direct date selection matches the native oracle for " + row.name, () => {
    const resolve = () => resolveDirectDateSelection(row.input, row.today);
    if ("error" in row.expected) {
      assert.throws(resolve, error => error instanceof DirectDateSelectionError &&
        error.code === row.expected.code && error.message === row.expected.error);
    } else {
      const selection = resolve();
      assert.deepEqual(selection, row.expected.v1);
      assert.deepEqual(projectDirectV2DateSelection(selection), row.expected.v2);
    }
  });
}

test("relative dates require a valid injected calendar day", () => {
  assert.throws(() => resolveDirectDateSelection({ yesterday: true }, ""),
    { message: "invalid local calendar date" });
});
