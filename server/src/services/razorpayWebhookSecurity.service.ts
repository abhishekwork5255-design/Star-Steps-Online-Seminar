import crypto from "crypto";

export const verifyRazorpayWebhookSignature = (
  rawBody: Buffer | undefined,
  signature: string | undefined,
  secret: string | undefined,
): boolean => {
  if (!rawBody || !signature || !secret) {
    return false;
  }

  if (!/^[a-f0-9]{64}$/i.test(signature)) {
    return false;
  }

  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest();

  const received = Buffer.from(signature, "hex");

  return (
    received.length === expected.length &&
    crypto.timingSafeEqual(received, expected)
  );
};
