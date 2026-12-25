import crypto from "crypto";

const LOCK_DURATION_MS = 5 * 60 * 1000;

type Query = Record<string, unknown>;
type Update = { $set: Record<string, unknown> };

export interface StudentLifecycleLockStore {
  findOneAndUpdate(
    filter: Query,
    update: Update,
    options: { returnDocument: "after"; upsert: true }
  ): Promise<unknown | null>;
  updateOne(filter: Query, update: Update): Promise<{ matchedCount: number }>;
  deleteOne(filter: Query): Promise<{ deletedCount: number }>;
}

export const normalizeStudentIdentity = (studentName: string, email: string) => ({
  emailNormalized: email.trim().toLowerCase(),
  studentNameNormalized: studentName.trim().replace(/\s+/g, " ").toLowerCase(),
});

export const getStudentIdentityHash = (
  studentName: string,
  email: string
): string => {
  const identity = normalizeStudentIdentity(studentName, email);
  return crypto
    .createHash("sha256")
    .update(
      `${identity.emailNormalized}\u0000${identity.studentNameNormalized}`,
      "utf8"
    )
    .digest("hex");
};

export const createStudentLifecycleLockService = (
  store: StudentLifecycleLockStore,
  generateToken: () => string = () => crypto.randomUUID(),
  getNow: () => Date = () => new Date()
) => {
  const acquire = async (identityHash: string): Promise<string | null> => {
    const now = getNow();
    const token = generateToken();
    const result = await store
      .findOneAndUpdate(
        {
          identityHash,
          $or: [
            { expiresAt: { $lte: now } },
            { expiresAt: { $exists: false } },
          ],
        },
        {
          $set: {
            identityHash,
            ownerToken: token,
            expiresAt: new Date(now.getTime() + LOCK_DURATION_MS),
          },
        },
        { returnDocument: "after", upsert: true }
      )
      .catch((error: unknown) => {
        // A held lock does not match the filter, so the upsert tries to insert
        // a second document and the unique index rejects it: lock is busy.
        if ((error as { code?: unknown } | null)?.code === 11000) return null;
        throw error;
      });
    return result ? token : null;
  };

  /** Waits briefly for short-lived holders, such as a parallel registration. */
  const acquireWithRetry = async (
    identityHash: string,
    timeoutMs = 5000,
    intervalMs = 150
  ): Promise<string | null> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const token = await acquire(identityHash);
      if (token || Date.now() >= deadline) return token;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  };

  const release = async (
    identityHash: string,
    token: string
  ): Promise<boolean> => {
    const result = await store.deleteOne({
      identityHash,
      ownerToken: token,
      expiresAt: { $gt: getNow() },
    });
    return result.deletedCount > 0;
  };

  const renew = async (
    identityHash: string,
    token: string
  ): Promise<boolean> => {
    const now = getNow();
    const result = await store.updateOne(
      {
        identityHash,
        ownerToken: token,
        expiresAt: { $gt: now },
      },
      {
        $set: {
          expiresAt: new Date(now.getTime() + LOCK_DURATION_MS),
        },
      }
    );
    return result.matchedCount > 0;
  };

  return { acquire, acquireWithRetry, release, renew };
};
