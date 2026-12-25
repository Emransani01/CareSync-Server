/**
 * Minimal collection contract needed for the scheduler lease. Using a narrow
 * structural type keeps this module independent from the MongoDB driver's
 * generic collection types while still being satisfied by a native
 * `mongoose.connection.collection(...)`.
 */
export interface SchedulerLeaseCollection {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount?: number }>;
  insertOne(document: Record<string, unknown>): Promise<unknown>;
  deleteOne(filter: Record<string, unknown>): Promise<unknown>;
}

export interface SchedulerLeaseAcquireInput {
  key: string;
  ownerId: string;
  ttlMs: number;
  now: Date;
}

export interface SchedulerLeaseRenewInput {
  key: string;
  ownerId: string;
  ttlMs: number;
  now: Date;
}

export interface SchedulerLeaseReleaseInput {
  key: string;
  ownerId: string;
}

export interface SchedulerLeaseStore {
  acquire(input: SchedulerLeaseAcquireInput): Promise<boolean>;
  renew(input: SchedulerLeaseRenewInput): Promise<boolean>;
  release(input: SchedulerLeaseReleaseInput): Promise<void>;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Durable, database-backed lease used to keep scheduled jobs from running
 * concurrently across multiple web instances.
 *
 * The lease lives in a small `scheduler_leases` collection keyed by `_id`
 * (MongoDB's built-in unique index). No application model or production index
 * migration is required. Expired leases can be taken over atomically; a
 * duplicate insert means another live owner holds the lease. The lease is only
 * an extra coordination layer: the stale-hold sweep's per-operator
 * `ScheduleLock` and conditional transactions remain the source of truth.
 */
export function createMongoSchedulerLeaseStore(
  getCollection: () => SchedulerLeaseCollection,
): SchedulerLeaseStore {
  return {
    async acquire(input) {
      const collection = getCollection();
      const now = input.now;
      const expiresAt = new Date(now.getTime() + input.ttlMs);
      const takeover = await collection.updateOne(
        {
          _id: input.key,
          $or: [{ expiresAt: { $lte: now } }, { ownerId: input.ownerId }],
        },
        {
          $set: {
            ownerId: input.ownerId,
            expiresAt,
            updatedAt: now,
          },
        },
      );
      if (takeover.modifiedCount === 1) {
        return true;
      }
      try {
        await collection.insertOne({
          _id: input.key,
          ownerId: input.ownerId,
          expiresAt,
          createdAt: now,
          updatedAt: now,
        });
        return true;
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          return false;
        }
        throw error;
      }
    },

    async renew(input) {
      const collection = getCollection();
      const result = await collection.updateOne(
        { _id: input.key, ownerId: input.ownerId },
        {
          $set: {
            expiresAt: new Date(input.now.getTime() + input.ttlMs),
            updatedAt: input.now,
          },
        },
      );
      return result.modifiedCount === 1;
    },

    async release(input) {
      await getCollection().deleteOne({
        _id: input.key,
        ownerId: input.ownerId,
      });
    },
  };
}
