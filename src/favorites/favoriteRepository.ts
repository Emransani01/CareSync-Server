import type { FavoriteTargetType } from "../models/shared/enums.js";

export interface FavoriteRecord {
  id: string;
  userId: string;
  targetType: FavoriteTargetType;
  targetId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AddFavoriteCommand {
  userId: string;
  targetType: FavoriteTargetType;
  targetId: string;
  now: Date;
}

export interface ListFavoritesQuery {
  userId: string;
  targetType?: FavoriteTargetType;
  skip: number;
  limit: number;
}

export interface PaginatedFavoriteRecords {
  items: FavoriteRecord[];
  totalItems: number;
}

export interface FavoriteRepository {
  addFavorite(command: AddFavoriteCommand): Promise<FavoriteRecord>;
  removeFavorite(
    userId: string,
    targetType: FavoriteTargetType,
    targetId: string,
  ): Promise<boolean>;
  listFavorites(query: ListFavoritesQuery): Promise<PaginatedFavoriteRecords>;
}
