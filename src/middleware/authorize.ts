import type { Request, RequestHandler } from "express";

import type { UserRole } from "../models/shared/enums.js";
import { AppError } from "../utils/appError.js";

export type OwnerIdResolver = (
  request: Request,
) => string | Promise<string>;

export function requireRole(...allowedRoles: readonly UserRole[]): RequestHandler {
  const allowed = new Set<UserRole>(allowedRoles);
  return (request, _response, next) => {
    if (!request.auth) {
      next(new AppError(401, "AUTH_REQUIRED", "Authentication is required."));
      return;
    }
    if (!allowed.has(request.auth.role)) {
      next(
        new AppError(
          403,
          "AUTH_FORBIDDEN",
          "You do not have permission to access this resource.",
        ),
      );
      return;
    }
    next();
  };
}

/**
 * Hides resource existence from non-owners by returning 404 for both missing
 * and unauthorized resources, preserving privacy and ownership semantics.
 */
export function requireOwnership(resolveOwnerId: OwnerIdResolver): RequestHandler {
  return async (request, _response, next) => {
    try {
      if (!request.auth) {
        throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
      }

      const ownerId = await resolveOwnerId(request);
      if (ownerId !== request.auth.userId) {
        throw new AppError(
          404,
          "RESOURCE_NOT_FOUND",
          "The requested resource was not found.",
        );
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
