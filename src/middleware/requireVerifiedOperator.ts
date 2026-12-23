import type { RequestHandler } from "express";

import {
  operatorNotVerified,
  operatorProfileNotFound,
} from "../operators/operatorErrors.js";
import type { OperatorRepository } from "../operators/operatorRepository.js";
import { AppError } from "../utils/appError.js";

export interface RequireVerifiedOperatorDependencies {
  repository: Pick<OperatorRepository, "findProfileByUserId">;
}

/**
 * Blocks pending and rejected operators from verified-only professional
 * routes (patient queues, clinical data, analytics, prescriptions, notes).
 *
 * Must run after `authenticate` and `requireRole("operator")`. Application
 * status/profile routes intentionally do not use this guard so pending or
 * rejected operators can complete their application.
 */
export function createRequireVerifiedOperatorMiddleware(
  dependencies: RequireVerifiedOperatorDependencies,
): RequestHandler {
  return async (request, _response, next) => {
    try {
      if (!request.auth) {
        throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
      }
      if (request.auth.role !== "operator") {
        throw new AppError(
          403,
          "AUTH_FORBIDDEN",
          "You do not have permission to access this resource.",
        );
      }
      const profile = await dependencies.repository.findProfileByUserId(
        request.auth.userId,
      );
      if (!profile) {
        throw operatorProfileNotFound();
      }
      if (profile.verificationStatus !== "verified") {
        throw operatorNotVerified();
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
