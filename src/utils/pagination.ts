import type { PaginationMetadata } from "../discovery/discoveryDtos.js";
import { AppError } from "./appError.js";

export function computeSkip(page: number, limit: number): number {
  const skip = (page - 1) * limit;
  if (!Number.isSafeInteger(skip) || skip < 0) {
    throw new AppError(400, "VALIDATION_ERROR", "Request validation failed.", [
      {
        path: "page",
        code: "custom",
        message: "Requested page is outside the supported range.",
      },
    ]);
  }
  return skip;
}

export function buildPaginationMetadata(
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
