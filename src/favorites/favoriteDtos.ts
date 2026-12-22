import type { FavoriteTargetType } from "../models/shared/enums.js";
import type { FavoriteRecord } from "./favoriteRepository.js";

export interface FavoriteDto {
  id: string;
  targetType: FavoriteTargetType;
  targetId: string;
  createdAt: string;
}

export function toFavoriteDto(record: FavoriteRecord): FavoriteDto {
  return {
    id: record.id,
    targetType: record.targetType,
    targetId: record.targetId,
    createdAt: record.createdAt.toISOString(),
  };
}
