import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = path.resolve(
  "src",
  "features",
  "inventory",
  "inventory-flow-error.ts",
);

test("a frozen conversion lot conflict tells the user to cancel the conversion", async () => {
  const { toInventoryFlowActionError } = await import(
    pathToFileURL(modulePath).href
  );

  const result = toInventoryFlowActionError(
    new Error("FIFO_CONVERSION_ALLOCATION_UNAVAILABLE"),
  );

  assert.equal(result?.ok, false);
  assert.equal(result.error.code, "INVENTORY_CONVERSION_CONFLICT");
  assert.match(result.error.message, /냉동 전환 취소/);
});

test("unrelated errors keep the caller's generic failure", async () => {
  const { toInventoryFlowActionError } = await import(
    pathToFileURL(modulePath).href
  );

  assert.equal(toInventoryFlowActionError(new Error("boom")), null);
  assert.equal(
    toInventoryFlowActionError("FIFO_CONVERSION_ALLOCATION_UNAVAILABLE"),
    null,
  );
});
