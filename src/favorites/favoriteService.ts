import type { DiscoveryService } from "../discovery/discoveryService.js";
import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import { computeSkip } from "../utils/pagination.js";
import { parseWithZod } from "../utils/validation.js";
import {
  favoriteCreateSchema,
  favoriteListQuerySchema,
  favoriteTargetParamsSchema,
} from "../validation/favorite.schemas.js";
import { toFavoriteDto, type FavoriteDto } from "./favoriteDtos.js";
import { favoriteNotFound } from "./favoriteErrors.js";
import type { FavoriteRepository } from "./favoriteRepository.js";

export interface FavoriteServiceDependencies {
  repository: FavoriteRepository;
  discoveryService: Pick<DiscoveryService, "getOperator" | "getClinic" | "getDoctor">;
  now?: () => Date;
}

export interface FavoriteListResult {
  items: FavoriteDto[];
  pagination: PaginationMetadata;
}

function buildPagination(
  page: number,
  limit: number,
  totalItems: number,
): PaginationMetadata {
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / limit);
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

export class FavoriteService {
  private readonly repository: FavoriteRepository;
  private readonly discoveryService: Pick<
    DiscoveryService,
    "getOperator" | "getClinic" | "getDoctor"
  >;
  private readonly now: () => Date;

  constructor(dependencies: FavoriteServiceDependencies) {
    this.repository = dependencies.repository;
    this.discoveryService = dependencies.discoveryService;
    this.now = dependencies.now ?? (() => new Date());
  }

  private async assertPublicTarget(
    targetType: "operator" | "clinic" | "doctor",
    targetId: string,
  ): Promise<void> {
    try {
      if (targetType === "operator") {
        await this.discoveryService.getOperator(targetId);
      } else if (targetType === "clinic") {
        await this.discoveryService.getClinic(targetId);
      } else {
        await this.discoveryService.getDoctor(targetId);
      }
    } catch (error) {
      if (error instanceof Error && "statusCode" in error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404) {
          throw favoriteNotFound();
        }
      }
      throw error;
    }
  }

  async addFavorite(
    patientId: string,
    rawInput: unknown,
  ): Promise<FavoriteDto> {
    const input = parseWithZod(favoriteCreateSchema, rawInput);
    const targetId = input.targetId.toLowerCase();
    await this.assertPublicTarget(input.targetType, targetId);
    const record = await this.repository.addFavorite({
      userId: patientId,
      targetType: input.targetType,
      targetId,
      now: this.now(),
    });
    return toFavoriteDto(record);
  }

  async removeFavorite(
    patientId: string,
    rawParams: unknown,
  ): Promise<{ removed: true }> {
    const params = parseWithZod(favoriteTargetParamsSchema, rawParams);
    const removed = await this.repository.removeFavorite(
      patientId,
      params.targetType,
      params.targetId.toLowerCase(),
    );
    if (!removed) {
      throw favoriteNotFound();
    }
    return { removed: true };
  }

  async listFavorites(
    patientId: string,
    rawQuery: unknown,
  ): Promise<FavoriteListResult> {
    const query = parseWithZod(favoriteListQuerySchema, rawQuery ?? {});
    const skip = computeSkip(query.page, query.limit);
    const result = await this.repository.listFavorites({
      userId: patientId,
      ...(query.targetType ? { targetType: query.targetType } : {}),
      skip,
      limit: query.limit,
    });
    return {
      items: result.items.map(toFavoriteDto),
      pagination: buildPagination(query.page, query.limit, result.totalItems),
    };
  }
}
