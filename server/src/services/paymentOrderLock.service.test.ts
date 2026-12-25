import test from "node:test";
import assert from "node:assert/strict";
import { createPaymentOrderLockService } from "./paymentOrderLock.service.js";
import { matchesFilter } from "../test-utils/matchesFilter.js";

const createStore = () => {
  const registration: Record<string, unknown> = {
    _id: "registration-1",
    paymentOrderLockToken: "",
    paymentOrderLockUntil: null,
  };

  return {
    registration,

    async findOneAndUpdate(
      filter: Record<string, unknown>,
      update: { $set: Record<string, unknown> }
    ) {
      if (!matchesFilter(registration, filter)) return null;

      Object.assign(registration, update.$set);
      return { ...registration };
    },

    async updateOne(
      filter: Record<string, unknown>,
      update: { $set: Record<string, unknown> }
    ) {
      if (!matchesFilter(registration, filter)) return { matchedCount: 0 };

      Object.assign(registration, update.$set);
      return { matchedCount: 1 };
    },
  };
};

test("only one concurrent request acquires the registration lock", async () => {
  const store = createStore();
  let tokenNumber = 0;

  const service = createPaymentOrderLockService(
    store,
    () => `token-${++tokenNumber}`
  );

  const results = await Promise.all([
    service.acquire("registration-1"),
    service.acquire("registration-1"),
  ]);

  assert.equal(results.filter(Boolean).length, 1);
});

test("only the owner token can release the lock", async () => {
  const store = createStore();

  const service = createPaymentOrderLockService(
    store,
    () => "owner-token"
  );

  const token = await service.acquire("registration-1");
  assert.equal(token, "owner-token");

  const wrongRelease = await service.release(
    "registration-1",
    "wrong-token"
  );

  assert.equal(wrongRelease, false);
  assert.equal(store.registration.paymentOrderLockToken, "owner-token");

  const correctRelease = await service.release(
    "registration-1",
    "owner-token"
  );

  assert.equal(correctRelease, true);
  assert.equal(store.registration.paymentOrderLockToken, "");
});

test("expired lock can be acquired again", async () => {
  const store = createStore();

  store.registration.paymentOrderLockToken = "old-token";
  store.registration.paymentOrderLockUntil = new Date(Date.now() - 1000);

  const service = createPaymentOrderLockService(
    store,
    () => "new-token"
  );

  const token = await service.acquire("registration-1");

  assert.equal(token, "new-token");
  assert.equal(store.registration.paymentOrderLockToken, "new-token");
});

test("unknown registration cannot acquire a lock", async () => {
  const store = createStore();
  const service = createPaymentOrderLockService(store);

  const token = await service.acquire("unknown-registration");

  assert.equal(token, null);
});

const LOCK_MS = 5 * 60 * 1000;

const createClockedService = () => {
  const store = createStore();
  let now = new Date("2026-12-25T10:00:00.000Z");
  let tokenNumber = 0;
  const service = createPaymentOrderLockService(
    store,
    () => `token-${++tokenNumber}`,
    () => now
  );
  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  return { store, service, advance, getNow: () => now };
};

test("owner can renew an active lock and extends its lease", async () => {
  const { store, service, advance, getNow } = createClockedService();
  const token = await service.acquire("registration-1");
  advance(LOCK_MS - 1000);

  assert.equal(await service.renew("registration-1", token!), true);
  assert.equal(
    (store.registration.paymentOrderLockUntil as Date).getTime(),
    getNow().getTime() + LOCK_MS
  );

  advance(LOCK_MS - 1000);
  assert.equal(await service.acquire("registration-1"), null);
});

test("wrong token cannot renew the lock", async () => {
  const { store, service } = createClockedService();
  await service.acquire("registration-1");
  const before = store.registration.paymentOrderLockUntil;

  assert.equal(await service.renew("registration-1", "wrong-token"), false);
  assert.equal(store.registration.paymentOrderLockUntil, before);
});

test("expired lock cannot be renewed and can be taken over", async () => {
  const { store, service, advance } = createClockedService();
  const stale = await service.acquire("registration-1");
  advance(LOCK_MS);

  assert.equal(await service.renew("registration-1", stale!), false);
  const next = await service.acquire("registration-1");
  assert.ok(next);
  assert.equal(await service.release("registration-1", stale!), false);
  assert.equal(store.registration.paymentOrderLockToken, next);
});

test("unknown registration cannot renew or release a lock", async () => {
  const { service } = createClockedService();
  assert.equal(await service.renew("unknown", "token"), false);
  assert.equal(await service.release("unknown", "token"), false);
});
