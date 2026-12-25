import test from "node:test";
import assert from "node:assert/strict";
import {
  createStudentLifecycleLockService,
  getStudentIdentityHash,
} from "./student-lifecycle-lock.service.js";
import { matchesFilter } from "../../test-utils/matchesFilter.js";

const LOCK_MS = 5 * 60 * 1000;
type Doc = Record<string, unknown>;

/** In-memory collection with a unique identityHash index, like the real one. */
const setup = () => {
  const docs: Doc[] = [];
  let now = new Date("2026-12-25T10:00:00.000Z");
  let tokenNumber = 0;

  const service = createStudentLifecycleLockService(
    {
      async findOneAndUpdate(filter, update) {
        const match = docs.find((doc) => matchesFilter(doc, filter));
        if (match) return Object.assign(match, update.$set);
        if (docs.some((doc) => doc.identityHash === update.$set.identityHash)) {
          throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
        }
        docs.push({ ...update.$set });
        return docs[docs.length - 1];
      },
      async updateOne(filter, update) {
        const match = docs.find((doc) => matchesFilter(doc, filter));
        if (match) Object.assign(match, update.$set);
        return { matchedCount: match ? 1 : 0 };
      },
      async deleteOne(filter) {
        const index = docs.findIndex((doc) => matchesFilter(doc, filter));
        if (index >= 0) docs.splice(index, 1);
        return { deletedCount: index >= 0 ? 1 : 0 };
      },
    },
    () => `token-${++tokenNumber}`,
    () => now
  );

  return {
    docs,
    service,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
};

test("identity hash normalizes name and email and hides personal data", () => {
  const hash = getStudentIdentityHash("  Asha   Rao ", " Parent@Example.com ");
  assert.equal(hash, getStudentIdentityHash("asha rao", "parent@example.com"));
  assert.notEqual(hash, getStudentIdentityHash("Ravi Rao", "parent@example.com"));
  assert.match(hash, /^[a-f0-9]{64}$/);
});

test("only one concurrent caller acquires an identity", async () => {
  const { service, docs } = setup();
  const tokens = await Promise.all(
    Array.from({ length: 10 }, () => service.acquire("identity"))
  );
  assert.equal(tokens.filter(Boolean).length, 1);
  assert.equal(docs.length, 1);
});

test("a busy lock returns null instead of leaking a duplicate-key error", async () => {
  const { service } = setup();
  assert.ok(await service.acquire("identity"));
  assert.equal(await service.acquire("identity"), null);
  assert.ok(await service.acquire("another-identity"));
});

test("errors other than duplicate key are not swallowed", async () => {
  const failure = new Error("network down");
  const service = createStudentLifecycleLockService({
    findOneAndUpdate: async () => { throw failure; },
    updateOne: async () => ({ matchedCount: 0 }),
    deleteOne: async () => ({ deletedCount: 0 }),
  });
  await assert.rejects(service.acquire("identity"), failure);
});

test("wrong token can neither release nor renew", async () => {
  const { service, docs } = setup();
  const token = await service.acquire("identity");
  const expiresAt = docs[0].expiresAt;
  assert.equal(await service.release("identity", "wrong"), false);
  assert.equal(await service.renew("identity", "wrong"), false);
  assert.equal(docs[0].ownerToken, token);
  assert.equal(docs[0].expiresAt, expiresAt);
});

test("owner renewal extends the lease", async () => {
  const { service, advance } = setup();
  const token = await service.acquire("identity");
  advance(LOCK_MS - 1000);
  assert.equal(await service.renew("identity", token!), true);
  advance(LOCK_MS - 1000);
  assert.equal(await service.acquire("identity"), null);
});

test("expired lock cannot be renewed, can be reacquired, and stale owner is powerless", async () => {
  const { service, docs, advance } = setup();
  const stale = await service.acquire("identity");
  advance(LOCK_MS);
  assert.equal(await service.renew("identity", stale!), false);
  const next = await service.acquire("identity");
  assert.ok(next);
  assert.equal(await service.release("identity", stale!), false);
  assert.equal(docs[0].ownerToken, next);
});

test("release makes the identity available again", async () => {
  const { service, docs } = setup();
  const token = await service.acquire("identity");
  assert.equal(await service.release("identity", token!), true);
  assert.equal(docs.length, 0);
  assert.ok(await service.acquire("identity"));
});

test("unknown identity cannot be renewed or released", async () => {
  const { service } = setup();
  assert.equal(await service.renew("unknown", "token"), false);
  assert.equal(await service.release("unknown", "token"), false);
});

test("acquireWithRetry waits for a short holder and gives up at its deadline", async () => {
  const { service } = setup();
  const token = await service.acquire("identity");
  assert.equal(await service.acquireWithRetry("identity", 20, 5), null);
  setTimeout(() => void service.release("identity", token!), 15);
  assert.ok(await service.acquireWithRetry("identity", 1000, 5));
});
