import { Types, type Model } from "mongoose";

import { AvailabilityRule } from "../models/AvailabilityRule.model.js";
import { Clinic } from "../models/Clinic.model.js";
import { Department } from "../models/Department.model.js";
import { OperatorProfile } from "../models/OperatorProfile.model.js";
import { Slot } from "../models/Slot.model.js";
import { User } from "../models/User.model.js";
import { SeedError } from "./seedError.js";
import type {
  SeedModelName,
  SeedStore,
  SeedUpsertResult,
} from "./seedRunner.js";

async function upsertWithModel<T>(
  Model: Model<T>,
  modelName: SeedModelName,
  filter: Record<string, unknown>,
  document: Record<string, unknown>,
): Promise<SeedUpsertResult> {
  // Validate against the real Mongoose schema before writing. This respects
  // schema defaults, enums, custom validators, and pre-validate hooks.
  const candidate = new Model(document as unknown as T);
  await candidate.validate();

  // Insert-only upsert: $setOnInsert is ignored when the natural-key filter
  // matches an existing record. timestamps:false prevents Mongoose from
  // touching updatedAt on an existing record.
  const result = await Model.updateOne(
    filter,
    { $setOnInsert: document },
    { upsert: true, timestamps: false, runValidators: true },
  );

  const created = result.upsertedCount === 1 || result.upsertedId != null;

  const persisted = await Model.findOne(filter, { _id: 1 })
    .lean<{ _id: Types.ObjectId }>()
    .exec();

  if (!persisted) {
    throw new SeedError(
      "SEED_UPSERT_FAILED",
      `Synthetic seed upsert did not persist a ${modelName} record.`,
    );
  }

  return { id: persisted._id, created };
}

/**
 * Production seed store backed by the real Mongoose models.
 * It performs only insert-if-missing upserts; there are no delete or
 * overwrite operations anywhere in the seed framework.
 */
export function createMongooseSeedStore(): SeedStore {
  return {
    async upsert(modelName, filter, document) {
      switch (modelName) {
        case "Department":
          return upsertWithModel(
            Department,
            modelName,
            filter,
            document,
          );
        case "Clinic":
          return upsertWithModel(Clinic, modelName, filter, document);
        case "User":
          return upsertWithModel(User, modelName, filter, document);
        case "OperatorProfile":
          return upsertWithModel(
            OperatorProfile,
            modelName,
            filter,
            document,
          );
        case "AvailabilityRule":
          return upsertWithModel(
            AvailabilityRule,
            modelName,
            filter,
            document,
          );
        case "Slot":
          return upsertWithModel(Slot, modelName, filter, document);
        default:
          throw new SeedError(
            "SEED_UPSERT_FAILED",
            "Unsupported synthetic seed model.",
          );
      }
    },
  };
}
