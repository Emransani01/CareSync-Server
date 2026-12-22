import { Router, type Request } from "express";

import type { AuditLogService, AuditActor } from "../audit/auditService.js";
import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AdminAuditLogsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  auditService: AuditLogService;
}

function adminActor(request: Request): AuditActor {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  if (request.auth.role !== "admin") {
    throw new AppError(
      403,
      "AUTH_FORBIDDEN",
      "You do not have permission to access this resource.",
    );
  }
  return { actorId: request.auth.userId, actorRole: "admin" };
}

/**
 * Read-only audit inspection plus correction-as-new-event. No update or delete
 * endpoint exists for audit records.
 */
export function createAdminAuditLogsRouter(
  dependencies: AdminAuditLogsRouterDependencies,
): Router {
  const { authService, config, auditService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await auditService.listAuditLogs(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:auditId",
    asyncRoute(async (request, response) => {
      const auditLog = await auditService.getAuditLog(request.params.auditId);
      response.status(200).json({ success: true, data: { auditLog } });
    }),
  );

  router.post(
    "/:auditId/corrections",
    asyncRoute(async (request, response) => {
      const correction = await auditService.appendCorrection(
        adminActor(request),
        request.params.auditId,
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { auditLog: correction } });
    }),
  );

  return router;
}
