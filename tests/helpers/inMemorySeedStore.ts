import { Types } from "mongoose";

import type {
  SeedModelName,
  SeedStore,
  SeedUpsertResult,
} from "../../src/seed/seedRunner.js";

type StoredDocument = Record<string, unknown> & { _id: Types.ObjectId };

export interface UpsertCall {
  model: SeedModelName;
  filter: Record<string, unknown>;
  document: Record<string, unknown>;
}

function cloneValue(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return new Types.ObjectId(value);
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    return value.map(cloneValue);
  }
  if (value !== null && typeof value === "object") {
    const cloned: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      cloned[key] = cloneValue(nested);
    }
    return cloned;
  }
  return value;
}

function cloneRecord(record: Record<string, unknown>): Record<string, unknown> {
  return cloneValue(record) as Record<string, unknown>;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  return left === right;
}

/**
 * In-memory test double implementing the same insert-only upsert contract as
 * the Mongoose seed store. It never connects to a database and exposes no
 * update or delete operations.
 */
export class InMemorySeedStore implements SeedStore {
  private readonly collections = new Map<SeedModelName, StoredDocument[]>();

  public readonly upsertCalls: UpsertCall[] = [];

  private collection(model: SeedModelName): StoredDocument[] {
    let items = this.collections.get(model);
    if (!items) {
      items = [];
      this.collections.set(model, items);
    }
    return items;
  }

  async upsert(
    model: SeedModelName,
    filter: Record<string, unknown>,
    document: Record<string, unknown>,
  ): Promise<SeedUpsertResult> {
    this.upsertCalls.push({
      model,
      filter: cloneRecord(filter),
      document: cloneRecord(document),
    });

    const items = this.collection(model);
    const existing = items.find((record) =>
      Object.entries(filter).every(([key, value]) =>
        valuesEqual(record[key], value),
      ),
    );

    if (existing) {
      return { id: new Types.ObjectId(existing._id), created: false };
    }

    const stored = {
      ...cloneRecord(document),
      _id: new Types.ObjectId(),
    } as StoredDocument;
    items.push(stored);
    return { id: new Types.ObjectId(stored._id), created: true };
  }

  preload(
    model: SeedModelName,
    record: Record<string, unknown>,
  ): Types.ObjectId {
    const cloned = cloneRecord(record);
    const existingId = cloned._id;
    delete cloned._id;

    const id =
      existingId instanceof Types.ObjectId
        ? new Types.ObjectId(existingId)
        : new Types.ObjectId();

    this.collection(model).push({ ...cloned, _id: id } as StoredDocument);
    return new Types.ObjectId(id);
  }

  records(model: SeedModelName): StoredDocument[] {
    return (this.collections.get(model) ?? []).map(
      (record) => cloneRecord(record) as StoredDocument,
    );
  }

  count(model: SeedModelName): number {
    return this.collections.get(model)?.length ?? 0;
  }

  totalCount(): number {
    let total = 0;
    for (const items of this.collections.values()) {
      total += items.length;
    }
    return total;
  }
}
