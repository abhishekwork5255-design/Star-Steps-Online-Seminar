import test from "node:test";
import assert from "node:assert/strict";
import {
  createReceiptDeliveryService,
  type ReceiptChannel,
  type ReceiptPaymentStore,
} from "./receiptDelivery.service.js";

type PaymentState = Record<string, unknown>;

const makeStore = () => {
  const payment: PaymentState = {
    _id: "payment-1",
    status: "paid",
    receiptEmailSent: false,
    receiptWhatsAppSent: false,
    receiptSent: false,
    receiptEmailLeaseUntil: null,
    receiptWhatsAppLeaseUntil: null,
    receiptEmailClaimToken: "",
    receiptWhatsAppClaimToken: "",
  };

  const matches = (filter: Record<string, unknown>) => {
    for (const [key, condition] of Object.entries(filter)) {
      if (key === "$or") {
        const alternatives = condition as Record<string, unknown>[];
        if (!alternatives.some(matches)) return false;
        continue;
      }

      const actual = payment[key];

      if (
        condition &&
        typeof condition === "object" &&
        !(condition instanceof Date)
      ) {
        const operators = condition as Record<string, unknown>;

        if ("$ne" in operators && actual === operators.$ne) return false;
        if ("$exists" in operators) {
          const exists = actual !== undefined;
          if (exists !== operators.$exists) return false;
        }
        if ("$lte" in operators) {
          if (!(actual instanceof Date)) return false;
          if (actual.getTime() > (operators.$lte as Date).getTime()) {
            return false;
          }
        }
      } else if (actual !== condition) {
        return false;
      }
    }

    return true;
  };

  const store: ReceiptPaymentStore = {
    async findOneAndUpdate(filter, update, _options) {
      if (!matches(filter)) return null;
      Object.assign(payment, update.$set);
      return { ...payment };
    },

    async updateOne(filter, update) {
      if (!matches(filter)) return { matchedCount: 0 };
      Object.assign(payment, update.$set);
      return { matchedCount: 1 };
    },
  };

  return { payment, store };
};

const createService = (
  store: ReceiptPaymentStore,
  tokens: string[],
  getNow: () => Date
) => {
  let index = 0;

  return createReceiptDeliveryService(
    store,
    () => tokens[index++] ?? `token-${index}`,
    getNow
  );
};

test("only one concurrent claim succeeds for the same channel", async () => {
  const { store } = makeStore();
  const service = createService(
    store,
    ["claim-a", "claim-b"],
    () => new Date("2026-12-16T10:00:00Z")
  );

  const results = await Promise.all([
    service.claim("payment-1", "email"),
    service.claim("payment-1", "email"),
  ]);

  assert.equal(results.filter(Boolean).length, 1);
});

test("email and WhatsApp claims are independent", async () => {
  const { store } = makeStore();
  const service = createService(
    store,
    ["email-token", "whatsapp-token"],
    () => new Date("2026-12-16T10:00:00Z")
  );

  const email = await service.claim("payment-1", "email");
  const whatsapp = await service.claim("payment-1", "whatsapp");

  assert.equal(email, "email-token");
  assert.equal(whatsapp, "whatsapp-token");
});

test("successful completion marks channel and overall receipt", async () => {
  const { payment, store } = makeStore();
  const service = createService(
    store,
    ["email-token", "whatsapp-token"],
    () => new Date("2026-12-16T10:00:00Z")
  );

  const email = await service.claim("payment-1", "email");
  const whatsapp = await service.claim("payment-1", "whatsapp");

  await service.complete("payment-1", "email", email!);
  assert.equal(payment.receiptEmailSent, true);
  assert.equal(payment.receiptSent, false);

  await service.complete("payment-1", "whatsapp", whatsapp!);
  assert.equal(payment.receiptWhatsAppSent, true);
  assert.equal(payment.receiptSent, true);
});

test("releasing a failed claim allows a retry", async () => {
  const { store } = makeStore();
  const service = createService(
    store,
    ["first-token", "retry-token"],
    () => new Date("2026-12-16T10:00:00Z")
  );

  const first = await service.claim("payment-1", "email");
  await service.release("payment-1", "email", first!);

  const retry = await service.claim("payment-1", "email");
  assert.equal(retry, "retry-token");
});

test("expired lease allows a new claim", async () => {
  const { store } = makeStore();
  let now = new Date("2026-12-16T10:00:00Z");

  const service = createService(
    store,
    ["first-token", "expired-retry"],
    () => now
  );

  const first = await service.claim("payment-1", "email");
  assert.equal(first, "first-token");

  now = new Date("2026-12-16T10:06:00Z");

  const retry = await service.claim("payment-1", "email");
  assert.equal(retry, "expired-retry");
});

test("stale claim token cannot complete a newer claim", async () => {
  const { payment, store } = makeStore();
  const service = createService(
    store,
    ["old-token", "new-token"],
    () => new Date("2026-12-16T10:00:00Z")
  );

  const oldToken = await service.claim("payment-1", "email");
  await service.release("payment-1", "email", oldToken!);

  const newToken = await service.claim("payment-1", "email");
  await service.complete("payment-1", "email", oldToken!);

  assert.equal(payment.receiptEmailSent, false);

  await service.complete("payment-1", "email", newToken!);
  assert.equal(payment.receiptEmailSent, true);
});

test("unpaid payment cannot claim a receipt", async () => {
  const { payment, store } = makeStore();
  payment.status = "created";

  const service = createService(
    store,
    ["unused-token"],
    () => new Date("2026-12-16T10:00:00Z")
  );

  const result = await service.claim("payment-1", "email");
  assert.equal(result, null);
});
