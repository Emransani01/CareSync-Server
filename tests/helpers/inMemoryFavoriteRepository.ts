import { Types } from "mongoose";

import type {
  AddFavoriteCommand,
  FavoriteRecord,
  FavoriteRepository,
  ListFavoritesQuery,
  PaginatedFavoriteRecords,
} from "../../src/favorites/favoriteRepository.js";

export class InMemoryFavoriteRepository implements FavoriteRepository {
  public readonly favorites: FavoriteRecord[] = [];

  async addFavorite(command: AddFavoriteCommand): Promise<FavoriteRecord> {
    const existing = this.favorites.find(
      (entry) =>
        entry.userId === command.userId &&
        entry.targetType === command.targetType &&
        entry.targetId === command.targetId,
    );
    if (existing) {
      return { ...existing, createdAt: new Date(existing.createdAt), updatedAt: new Date(existing.updatedAt) };
    }
    const record: FavoriteRecord = {
      id: new Types.ObjectId().toHexString(),
      userId: command.userId,
      targetType: command.targetType,
      targetId: command.targetId,
      createdAt: new Date(command.now),
      updatedAt: new Date(command.now),
    };
    this.favorites.push(record);
    return { ...record };
  }

  async removeFavorite(
    userId: string,
    targetType: "operator" | "clinic",
    targetId: string,
  ): Promise<boolean> {
    const index = this.favorites.findIndex(
      (entry) =>
        entry.userId === userId &&
        entry.targetType === targetType &&
        entry.targetId === targetId,
    );
    if (index < 0) return false;
    this.favorites.splice(index, 1);
    return true;
  }

  async listFavorites(
    query: ListFavoritesQuery,
  ): Promise<PaginatedFavoriteRecords> {
    const filtered = this.favorites
      .filter(
        (entry) =>
          entry.userId === query.userId &&
          (query.targetType === undefined ||
            entry.targetType === query.targetType),
      )
      .sort(
        (left, right) =>
          right.createdAt.getTime() - left.createdAt.getTime() ||
          right.id.localeCompare(left.id),
      );
    return {
      items: filtered
        .slice(query.skip, query.skip + query.limit)
        .map((entry) => ({
          ...entry,
          createdAt: new Date(entry.createdAt),
          updatedAt: new Date(entry.updatedAt),
        })),
      totalItems: filtered.length,
    };
  }
}
