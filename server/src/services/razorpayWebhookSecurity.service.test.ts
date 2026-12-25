import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { verifyRazorpayWebhookSignature } from "./razorpayWebhookSecurity.service.js";

const secret = "local-webhook-test-secret";
const rawBody = Buffer.from('{"event":"payment.captured"}');

const sign = (body: Buffer, key: string) =>
  crypto.createHmac("sha256", key).update(body).digest("hex");

test("accepts a valid Razorpay webhook signature", () => {
  assert.equal(
    verifyRazorpayWebhookSignature(rawBody, sign(rawBody, secret), secret),
    true,
  );
});

test("rejects an invalid signature", () => {
  assert.equal(
    verifyRazorpayWebhookSignature(rawBody, "a".repeat(64), secret),
    false,
  );
});

test("rejects a signature generated with another secret", () => {
  assert.equal(
    verifyRazorpayWebhookSignature(
      rawBody,
      sign(rawBody, "another-secret"),
      secret,
    ),
    false,
  );
});

test("rejects missing raw body, signature, or secret", () => {
  assert.equal(verifyRazorpayWebhookSignature(undefined, "a".repeat(64), secret), false);
  assert.equal(verifyRazorpayWebhookSignature(rawBody, undefined, secret), false);
  assert.equal(verifyRazorpayWebhookSignature(rawBody, "a".repeat(64), undefined), false);
});

test("rejects malformed signature formats", () => {
  assert.equal(verifyRazorpayWebhookSignature(rawBody, "not-a-signature", secret), false);
  assert.equal(verifyRazorpayWebhookSignature(rawBody, "a".repeat(63), secret), false);
});
