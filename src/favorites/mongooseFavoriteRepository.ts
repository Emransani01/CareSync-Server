import { Types } from "mongoose";

import { Favorite, type FavoriteDocument } from "../models/Favorite.model.js";
import type {
  AddFavoriteCommand,
  FavoriteRecord,
  FavoriteRepository,
  ListFavoritesQuery,
  PaginatedFavoriteRecords,
} from "./favoriteRepository.js";

const OBJECT_ID_HEX_PATTERN = /^[a-f0-9]{24}$/i;

function isObjectIdHex(value: string): boolean {
  return OBJECT_ID_HEX_PATTERN.test(value);
}

function toFavoriteRecord(document: FavoriteDocument): FavoriteRecord {
  return {
    id: document._id.toString(),
    userId: document.userId.toString(),
    targetType: document.targetType,
    targetId: document.targetId.toString(),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

export function createMongooseFavoriteRepository(): FavoriteRepository {
  return {
    async addFavorite(command: AddFavoriteCommand): Promise<FavoriteRecord> {
      try {
        const favorite = await Favorite.findOneAndUpdate(
          {
            userId: new Types.ObjectId(command.userId),
            targetType: command.targetType,
            targetId: new Types.ObjectId(command.targetId),
          },
          {
            $setOnInsert: {
              userId: new Types.ObjectId(command.userId),
              targetType: command.targetType,
              targetId: new Types.ObjectId(command.targetId),
            },
          },
          { returnDocument: "after", upsert: true, setDefaultsOnInsert: true },
        ).exec();
        return toFavoriteRecord(favorite);
      } catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error;
        }
        const existing = await Favorite.findOne({
          userId: new Types.ObjectId(command.userId),
          targetType: command.targetType,
          targetId: new Types.ObjectId(command.targetId),
        }).exec();
        if (!existing) throw error;
        return toFavoriteRecord(existing);
      }
    },

    async removeFavorite(userId, targetType, targetId) {
      if (!isObjectIdHex(userId) || !isObjectIdHex(targetId)) {
        return false;
      }
      const result = await Favorite.deleteOne({
        userId: new Types.ObjectId(userId),
        targetType,
        targetId: new Types.ObjectId(targetId),
      }).exec();
      return result.deletedCount === 1;
    },

    async listFavorites(
      query: ListFavoritesQuery,
    ): Promise<PaginatedFavoriteRecords> {
      const filter: Record<string, unknown> = {
        userId: new Types.ObjectId(query.userId),
      };
      if (query.targetType) {
        filter.targetType = query.targetType;
      }
      const [items, totalItems] = await Promise.all([
        Favorite.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(query.skip)
          .limit(query.limit)
          .exec(),
        Favorite.countDocuments(filter).exec(),
      ]);
      return { items: items.map(toFavoriteRecord), totalItems };
    },
  };
}
