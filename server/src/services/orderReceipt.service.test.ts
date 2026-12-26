import assert from "node:assert/strict";
import { mock, test } from "node:test";
import {
  createOrderReceipt,
  RAZORPAY_RECEIPT_MAX_LENGTH,
  validateOrderReceipt,
} from "./orderReceipt.service.js";

const id = "a1b2c3d4e5f60718293a4b5c";

test("39 and 40 characters are accepted unchanged, 41 are refused", () => {
  assert.equal(RAZORPAY_RECEIPT_MAX_LENGTH, 40);
  for (const length of [39, 40]) {
    assert.equal(validateOrderReceipt("a".repeat(length)), "a".repeat(length));
  }
  assert.throws(() => validateOrderReceipt("a".repeat(41)), /too long/);
});

test("the limit also applies to generated receipts, which are never cut", () => {
  // "sem_" + ID + "_" + one character of time.
  assert.equal(createOrderReceipt("sem", "a".repeat(33), 1).length, 39);
  assert.equal(createOrderReceipt("sem", "a".repeat(34), 1).length, 40);
  assert.throws(() => createOrderReceipt("sem", "a".repeat(35), 1), /too long/);
});

test("unsupported characters are refused", () => {
  for (const bad of ["", "a b", "a/b", "a.b", "a#b", "a\n", "é", "नमस्ते", "😀", "${x}", '{"$ne":null}']) {
    assert.throws(() => validateOrderReceipt(bad), /unsupported/, JSON.stringify(bad));
  }
  assert.throws(() => createOrderReceipt("sem", { $ne: null }, 1), /unsupported/);
});

test("the record can be read back from the receipt, for decades", () => {
  for (const kind of ["sem", "res"] as const) {
    for (const year of [2026, 2058, 2090]) {
      const time = Date.UTC(year, 0, 1);
      const receipt = createOrderReceipt(kind, id, time);
      assert.ok(receipt.length <= 40, receipt);
      const [, readKind, readId, readTime] = /^(sem|res)_([a-f0-9]{24})_([a-z0-9]+)$/.exec(receipt)!;
      assert.deepEqual([readKind, readId, parseInt(readTime, 36)], [kind, id, time]);
    }
  }
});

test("receipts are unique even within one millisecond", () => {
  const clock = mock.method(Date, "now", () => 1_800_000_000_000);
  try {
    const receipts = Array.from({ length: 1000 }, () => createOrderReceipt("sem", id));
    assert.equal(new Set(receipts).size, 1000);
    assert.ok(receipts.every((receipt) => receipt.length === 37));
  } finally {
    clock.mock.restore();
  }
});

test("record and kind also distinguish receipts", () => {
  assert.notEqual(createOrderReceipt("sem", id, 1), createOrderReceipt("res", id, 1));
  assert.notEqual(createOrderReceipt("sem", id, 1), createOrderReceipt("sem", id.replace("a", "b"), 1));
});
