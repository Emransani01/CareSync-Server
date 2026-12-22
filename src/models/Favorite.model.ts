import { Schema, Types, type HydratedDocument } from "mongoose";

import { COLLECTION_NAMES } from "./shared/collectionNames.js";
import {
  FAVORITE_TARGET_TYPES,
  type FavoriteTargetType,
} from "./shared/enums.js";
import { objectIdRef } from "./shared/refs.js";
import { registerModel } from "./shared/registerModel.js";
import {
  applyModelConventions,
  MODEL_SCHEMA_OPTIONS,
} from "./shared/schema.js";

export const FAVORITE_MODEL_NAME = "Favorite" as const;

export interface FavoriteFields {
  userId: Types.ObjectId;
  targetType: FavoriteTargetType;
  targetId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const favoriteSchema = new Schema<FavoriteFields>(
  {
    userId: objectIdRef("User"),
    targetType: {
      type: String,
      enum: [...FAVORITE_TARGET_TYPES],
      required: true,
    },
    // Polymorphic target: "operator" targets a User with role operator;
    // "clinic" targets a Clinic. The target collection is selected by
    // targetType, so no single ref is declared here.
    targetId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
  },
  MODEL_SCHEMA_OPTIONS,
);

applyModelConventions(favoriteSchema);

favoriteSchema.index(
  { userId: 1, targetType: 1, targetId: 1 },
  { unique: true, name: "uniq_favorites_user_target" },
);

favoriteSchema.index(
  { targetType: 1, targetId: 1 },
  { name: "idx_favorites_target" },
);

export const Favorite = registerModel<FavoriteFields>(
  FAVORITE_MODEL_NAME,
  COLLECTION_NAMES.favorites,
  favoriteSchema,
);

export type FavoriteDocument = HydratedDocument<FavoriteFields>;
