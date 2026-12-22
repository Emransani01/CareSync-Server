import {
  INDEX_BOOTSTRAP_MODELS,
  type IndexBootstrapModel,
} from "./indexCatalog.js";

const SUPPORTED_INDEX_OPTION_KEYS = new Set([
  "name",
  "unique",
  "sparse",
  "partialFilterExpression",
  "collation",
  "expireAfterSeconds",
  "hidden",
]);

export type IndexPlanStatus = "present" | "missing" | "conflict";

export interface IndexPlanEntry {
  modelName: string;
  collectionName: string;
  indexName: string;
  key: Record<string, unknown>;
  unique: boolean;
  status: IndexPlanStatus;
  reason?: string;
  duplicateKeyCount?: number;
  duplicateDocumentCount?: number;
}

export interface RetainedIndexEntry {
  modelName: string;
  collectionName: string;
  indexName: string;
}

export interface IndexBootstrapPlan {
  entries: IndexPlanEntry[];
  missing: IndexPlanEntry[];
  duplicateBlockers: IndexPlanEntry[];
  conflicts: IndexPlanEntry[];
  retainedExisting: RetainedIndexEntry[];
  totals: {
    models: number;
    declaredIndexes: number;
    present: number;
    missing: number;
    conflicts: number;
    duplicateBlockers: number;
    retainedExisting: number;
  };
}

export interface CreatedIndexEntry {
  modelName: string;
  collectionName: string;
  indexName: string;
}

export type IndexBootstrapStatus =
  | "ok"
  | "missing"
  | "blocked"
  | "applied"
  | "failed";

export interface IndexBootstrapFailure {
  stage: "create" | "verify";
  reason:
    | "duplicate-key"
    | "index-conflict"
    | "creation-failed"
    | "verification-failed";
  modelName?: string;
  collectionName?: string;
  indexName?: string;
}

export interface IndexBootstrapResult {
  status: IndexBootstrapStatus;
  plan: IndexBootstrapPlan;
  created: CreatedIndexEntry[];
  failure?: IndexBootstrapFailure;
}

type DeclaredIndex = {
  modelName: string;
  collectionName: string;
  indexName: string;
  key: Record<string, unknown>;
  options: Record<string, unknown>;
  unique: boolean;
};

type ExistingIndex = {
  name?: string;
  key?: unknown;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: unknown;
  collation?: unknown;
  expireAfterSeconds?: number;
  hidden?: boolean;
};

type IndexCatalogModel = IndexBootstrapModel;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof Map)
  );
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortValue(item));
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortValue(value[key]);
    }
    return sorted;
  }
  return value;
}

function canonicalString(value: unknown): string {
  return JSON.stringify(sortValue(value)) ?? "undefined";
}

function keyEntries(key: unknown): Array<[string, unknown]> {
  if (key instanceof Map) {
    return [...key.entries()].map(([field, direction]) => [
      String(field),
      direction,
    ]);
  }
  if (isPlainObject(key)) {
    return Object.entries(key);
  }
  return [];
}

function canonicalKey(key: unknown): string {
  return canonicalString(
    keyEntries(key).map(([field, direction]) => [field, sortValue(direction)]),
  );
}

function canonicalFields(fields: Record<string, unknown>): unknown {
  return keyEntries(fields).map(([field, direction]) => [
    field,
    sortValue(direction),
  ]);
}

function normalizeCollation(
  collation: unknown,
): Record<string, unknown> | undefined {
  if (collation === undefined || collation === null) {
    return undefined;
  }
  if (!isPlainObject(collation)) {
    throw new Error("Declared index collation must be an object.");
  }

  const normalized: Record<string, unknown> = {
    locale: collation.locale,
    caseLevel: collation.caseLevel ?? false,
    caseFirst: collation.caseFirst ?? "off",
    strength: collation.strength ?? 3,
    numericOrdering: collation.numericOrdering ?? false,
    alternate: collation.alternate ?? "non-ignorable",
    maxVariable: collation.maxVariable ?? "punct",
    normalization: collation.normalization ?? false,
    backwards: collation.backwards ?? false,
  };

  for (const [field, value] of Object.entries(collation)) {
    if (field === "version" || field in normalized) {
      continue;
    }
    normalized[field] = value;
  }

  return normalized;
}

function isUniqueOption(options: Record<string, unknown>): boolean {
  const unique = options.unique;
  return unique === true || Array.isArray(unique);
}

function declaredIndexSpec(
  key: Record<string, unknown>,
  options: Record<string, unknown>,
): string {
  const spec: Record<string, unknown> = {
    key: canonicalFields(key),
    unique: isUniqueOption(options),
    sparse: options.sparse === true,
    hidden: options.hidden === true,
  };

  if (options.partialFilterExpression !== undefined) {
    spec.partialFilterExpression = options.partialFilterExpression;
  }
  if (options.collation !== undefined) {
    spec.collation = normalizeCollation(options.collation);
  }
  if (options.expireAfterSeconds !== undefined) {
    spec.expireAfterSeconds = options.expireAfterSeconds;
  }

  return canonicalString(spec);
}

function existingIndexSpec(index: ExistingIndex): string {
  const spec: Record<string, unknown> = {
    key: keyEntries(index.key).map(([field, direction]) => [
      field,
      sortValue(direction),
    ]),
    unique: index.unique === true,
    sparse: index.sparse === true,
    hidden: index.hidden === true,
  };

  if (index.partialFilterExpression !== undefined) {
    spec.partialFilterExpression = index.partialFilterExpression;
  }
  if (index.collation !== undefined) {
    spec.collation = normalizeCollation(index.collation);
  }
  if (index.expireAfterSeconds !== undefined) {
    spec.expireAfterSeconds = index.expireAfterSeconds;
  }

  return canonicalString(spec);
}

function listDeclaredIndexes(): DeclaredIndex[] {
  const declared: DeclaredIndex[] = [];

  for (const model of INDEX_BOOTSTRAP_MODELS) {
    for (const [fields, schemaOptions] of model.schema.indexes()) {
      const options = { ...schemaOptions } as Record<string, unknown>;
      for (const key of Object.keys(options)) {
        if (!SUPPORTED_INDEX_OPTION_KEYS.has(key)) {
          throw new Error(
            `Unsupported index option "${key}" declared on ${model.modelName}. Update the reviewed index bootstrap before deploying.`,
          );
        }
      }

      const indexName = options.name;
      if (typeof indexName !== "string" || indexName.trim().length === 0) {
        throw new Error(
          `Index on ${model.modelName} must declare an explicit name.`,
        );
      }

      declared.push({
        modelName: model.modelName,
        collectionName: model.collection.collectionName,
        indexName,
        key: fields as unknown as Record<string, unknown>,
        options,
        unique: isUniqueOption(options),
      });
    }
  }

  return declared;
}

function isNamespaceNotFoundError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as { code?: unknown; codeName?: unknown };
  return candidate.code === 26 || candidate.codeName === "NamespaceNotFound";
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function isIndexConflictError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 85 || code === 86;
}

async function listExistingIndexes(
  model: IndexCatalogModel,
): Promise<ExistingIndex[]> {
  try {
    const indexes = await model.collection.listIndexes().toArray();
    return indexes
      .filter((index) => index.name !== "_id_")
      .map((index) => index as unknown as ExistingIndex);
  } catch (error) {
    if (isNamespaceNotFoundError(error)) {
      return [];
    }
    throw error;
  }
}

async function findDuplicateKeys(
  model: IndexCatalogModel,
  declared: DeclaredIndex,
):
  Promise<{ duplicateKeyCount: number; duplicateDocumentCount: number } | null> {
  if (!declared.unique) {
    return null;
  }

  const keyFields = keyEntries(declared.key).map(([field]) => field);
  const stages: Record<string, unknown>[] = [];

  if (declared.options.partialFilterExpression !== undefined) {
    stages.push({
      $match: declared.options.partialFilterExpression,
    });
  }
  if (declared.options.sparse === true) {
    stages.push({
      $match: {
        $or: keyFields.map((field) => ({ [field]: { $exists: true } })),
      },
    });
  }

  const groupId = Object.fromEntries(
    keyFields.map((field, index) => [`k${index}`, `$${field}`]),
  );

  stages.push(
    { $group: { _id: groupId, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    {
      $group: {
        _id: null,
        duplicateKeyCount: { $sum: 1 },
        duplicateDocumentCount: { $sum: "$count" },
      },
    },
  );

  const aggregateOptions =
    declared.options.collation !== undefined
      ? ({
          collation: declared.options.collation,
        } as Parameters<typeof model.collection.aggregate>[1])
      : undefined;

  try {
    const rows = await model.collection
      .aggregate<{
        duplicateKeyCount: number;
        duplicateDocumentCount: number;
      }>(stages, aggregateOptions)
      .toArray();
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      duplicateKeyCount: row.duplicateKeyCount,
      duplicateDocumentCount: row.duplicateDocumentCount,
    };
  } catch (error) {
    if (isNamespaceNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

function toCreateIndexOptions(
  declared: DeclaredIndex,
): Record<string, unknown> {
  const options: Record<string, unknown> = {
    name: declared.indexName,
  };
  if (declared.unique) {
    options.unique = true;
  }
  if (declared.options.sparse === true) {
    options.sparse = true;
  }
  if (declared.options.partialFilterExpression !== undefined) {
    options.partialFilterExpression =
      declared.options.partialFilterExpression;
  }
  if (declared.options.collation !== undefined) {
    options.collation = declared.options.collation;
  }
  if (declared.options.expireAfterSeconds !== undefined) {
    options.expireAfterSeconds = declared.options.expireAfterSeconds;
  }
  if (declared.options.hidden === true) {
    options.hidden = true;
  }
  return options;
}

function findModel(modelName: string): IndexCatalogModel {
  const model = INDEX_BOOTSTRAP_MODELS.find(
    (candidate) => candidate.modelName === modelName,
  );
  if (!model) {
    throw new Error(`Unknown catalog model "${modelName}".`);
  }
  return model;
}

/**
 * Builds a read-only plan describing every schema-declared index against the
 * live MongoDB collections. It never creates, modifies, or drops indexes or
 * collections.
 *
 * Existing indexes with a matching name and definition are reported present.
 * Indexes with a matching name but different definition, or the same key
 * pattern under another definition/name, are reported as conflicts. Missing
 * unique indexes are preflighted for duplicate data that would block the
 * build; duplicate keys are counted without returning document values.
 */
export async function planIndexBootstrap(): Promise<IndexBootstrapPlan> {
  const declared = listDeclaredIndexes();
  const existingByCollection = new Map<string, ExistingIndex[]>();

  for (const model of INDEX_BOOTSTRAP_MODELS) {
    existingByCollection.set(
      model.collection.collectionName,
      await listExistingIndexes(model),
    );
  }

  const entries: IndexPlanEntry[] = [];
  const retainedExisting: RetainedIndexEntry[] = [];

  for (const model of INDEX_BOOTSTRAP_MODELS) {
    const collectionName = model.collection.collectionName;
    const existing = existingByCollection.get(collectionName) ?? [];
    const modelDeclared = declared.filter(
      (item) => item.collectionName === collectionName,
    );
    const declaredNames = new Set(
      modelDeclared.map((item) => item.indexName),
    );
    const declaredKeyPatterns = new Set(
      modelDeclared.map((item) => canonicalKey(item.key)),
    );

    for (const item of modelDeclared) {
      const byName = existing.find((index) => index.name === item.indexName);
      const declaredSpec = declaredIndexSpec(item.key, item.options);

      if (byName) {
        if (existingIndexSpec(byName) === declaredSpec) {
          entries.push({
            modelName: item.modelName,
            collectionName: item.collectionName,
            indexName: item.indexName,
            key: item.key,
            unique: item.unique,
            status: "present",
          });
        } else {
          entries.push({
            modelName: item.modelName,
            collectionName: item.collectionName,
            indexName: item.indexName,
            key: item.key,
            unique: item.unique,
            status: "conflict",
            reason:
              "An existing index with the same name has a different definition; it was not modified.",
          });
        }
        continue;
      }

      const sameKey = existing.find(
        (index) => canonicalKey(index.key) === canonicalKey(item.key),
      );
      if (sameKey) {
        entries.push({
          modelName: item.modelName,
          collectionName: item.collectionName,
          indexName: item.indexName,
          key: item.key,
          unique: item.unique,
          status: "conflict",
          reason: `An existing index "${sameKey.name ?? "unnamed"}" uses the same key pattern with a different definition; it was not modified.`,
        });
        continue;
      }

      const duplicates = await findDuplicateKeys(model, item);
      entries.push({
        modelName: item.modelName,
        collectionName: item.collectionName,
        indexName: item.indexName,
        key: item.key,
        unique: item.unique,
        status: "missing",
        ...(duplicates
          ? {
              duplicateKeyCount: duplicates.duplicateKeyCount,
              duplicateDocumentCount: duplicates.duplicateDocumentCount,
            }
          : {}),
      });
    }

    for (const index of existing) {
      const indexName = index.name ?? "";
      if (declaredNames.has(indexName)) {
        continue;
      }
      if (declaredKeyPatterns.has(canonicalKey(index.key))) {
        continue;
      }
      retainedExisting.push({
        modelName: model.modelName,
        collectionName,
        indexName,
      });
    }
  }

  const missing = entries.filter((entry) => entry.status === "missing");
  const duplicateBlockers = missing.filter(
    (entry) => entry.duplicateKeyCount !== undefined,
  );
  const conflicts = entries.filter((entry) => entry.status === "conflict");
  const present = entries.filter((entry) => entry.status === "present");

  return {
    entries,
    missing,
    duplicateBlockers,
    conflicts,
    retainedExisting,
    totals: {
      models: INDEX_BOOTSTRAP_MODELS.length,
      declaredIndexes: entries.length,
      present: present.length,
      missing: missing.length,
      conflicts: conflicts.length,
      duplicateBlockers: duplicateBlockers.length,
      retainedExisting: retainedExisting.length,
    },
  };
}

/**
 * Creates only missing declared indexes. It refuses to make any change when a
 * definition conflict or duplicate-key blocker exists, and it never drops or
 * rebuilds an existing index. Newly created indexes are verified with a second
 * read-only plan.
 *
 * A failed creation stops the run immediately. Indexes already created before
 * the failure remain (MongoDB index builds are not rolled back); re-running is
 * safe after the reported blocker is resolved manually.
 */
export async function applyIndexBootstrap(): Promise<IndexBootstrapResult> {
  const plan = await planIndexBootstrap();

  if (plan.conflicts.length > 0 || plan.duplicateBlockers.length > 0) {
    return { status: "blocked", plan, created: [] };
  }
  if (plan.missing.length === 0) {
    return { status: "ok", plan, created: [] };
  }

  const declaredByKey = new Map(
    listDeclaredIndexes().map((item) => [
      `${item.collectionName}\u0000${item.indexName}`,
      item,
    ]),
  );
  const created: CreatedIndexEntry[] = [];

  for (const entry of plan.missing) {
    const declared = declaredByKey.get(
      `${entry.collectionName}\u0000${entry.indexName}`,
    );
    if (!declared) {
      throw new Error(
        `Missing declared index metadata for ${entry.modelName}.${entry.indexName}.`,
      );
    }
    const model = findModel(entry.modelName);
    try {
      await model.collection.createIndex(
        declared.key as Parameters<
          typeof model.collection.createIndex
        >[0],
        toCreateIndexOptions(declared) as Parameters<
          typeof model.collection.createIndex
        >[1],
      );
      created.push({
        modelName: entry.modelName,
        collectionName: entry.collectionName,
        indexName: entry.indexName,
      });
    } catch (error) {
      return {
        status: "failed",
        plan,
        created,
        failure: {
          stage: "create",
          reason: isDuplicateKeyError(error)
            ? "duplicate-key"
            : isIndexConflictError(error)
              ? "index-conflict"
              : "creation-failed",
          modelName: entry.modelName,
          collectionName: entry.collectionName,
          indexName: entry.indexName,
        },
      };
    }
  }

  const verifiedPlan = await planIndexBootstrap();
  if (
    verifiedPlan.missing.length > 0 ||
    verifiedPlan.conflicts.length > 0 ||
    verifiedPlan.duplicateBlockers.length > 0
  ) {
    return {
      status: "failed",
      plan: verifiedPlan,
      created,
      failure: {
        stage: "verify",
        reason: "verification-failed",
      },
    };
  }

  return { status: "applied", plan: verifiedPlan, created };
}
