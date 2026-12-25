import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

process.env.NODE_ENV = "test";

let server: Server;
let baseUrl: string;

before(async () => {
  const { app } = await import("../server.js");
  server = app.listen(0);
  await once(server, "listening");

  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("health endpoint responds over HTTP", async () => {
  const response = await fetch(`${baseUrl}/api/v1/health`);
  const body = await response.json() as { success?: boolean; status?: string };

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.status, "healthy");
});

test("resume endpoint rejects malformed token", async () => {
  const response = await fetch(
    `${baseUrl}/api/v1/payments/resume/not-a-valid-token/create-order`,
    { method: "POST" },
  );
  const body = await response.json() as { success?: boolean; message?: string };

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
  assert.match(body.message ?? "", /invalid or expired/i);
});

test("verify endpoint rejects incomplete payment details", async () => {
  const response = await fetch(`${baseUrl}/api/v1/payments/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ razorpay_order_id: "order_test" }),
  });
  const body = await response.json() as { success?: boolean; message?: string };

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
  assert.match(body.message ?? "", /invalid or incomplete/i);
});


test("verify endpoint rejects an invalid Razorpay signature", async () => {
  const previousId = process.env.RAZORPAY_KEY_ID;
  const previousSecret = process.env.RAZORPAY_KEY_SECRET;

  process.env.RAZORPAY_KEY_ID = "rzp_test_http";
  process.env.RAZORPAY_KEY_SECRET = "http-test-secret";

  try {
    const response = await fetch(`${baseUrl}/api/v1/payments/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        razorpay_order_id: "order_http_test",
        razorpay_payment_id: "pay_http_test",
        razorpay_signature: "a".repeat(64),
      }),
    });

    const body = await response.json() as { success?: boolean; message?: string };

    assert.equal(response.status, 400);
    assert.equal(body.success, false);
    assert.match(body.message ?? "", /signature verification failed/i);
  } finally {
    if (previousId === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = previousId;

    if (previousSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = previousSecret;
  }
});

test("WhatsApp webhook rejects requests when App Secret is missing", async () => {
  const previousSecret = process.env.META_WHATSAPP_APP_SECRET;
  delete process.env.META_WHATSAPP_APP_SECRET;

  try {
    const response = await fetch(
      `${baseUrl}/api/v1/notifications/whatsapp/webhook`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entry: [] }),
      },
    );

    assert.equal(response.status, 503);
  } finally {
    if (previousSecret !== undefined) {
      process.env.META_WHATSAPP_APP_SECRET = previousSecret;
    }
  }
});

test("WhatsApp webhook rejects an invalid signature", async () => {
  const previousSecret = process.env.META_WHATSAPP_APP_SECRET;
  process.env.META_WHATSAPP_APP_SECRET = "local-http-test-secret";

  try {
    const response = await fetch(
      `${baseUrl}/api/v1/notifications/whatsapp/webhook`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": `sha256=${"a".repeat(64)}`,
        },
        body: JSON.stringify({ entry: [] }),
      },
    );

    assert.equal(response.status, 401);
  } finally {
    if (previousSecret === undefined) delete process.env.META_WHATSAPP_APP_SECRET;
    else process.env.META_WHATSAPP_APP_SECRET = previousSecret;
  }
});
