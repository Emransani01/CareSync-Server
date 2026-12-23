import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import type {
  DepartmentAdminActor,
  DepartmentAdminService,
} from "../departments/departmentService.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AdminDepartmentsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  departmentService: DepartmentAdminService;
}

function adminActor(request: Request): DepartmentAdminActor {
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
 * Admin-only department (platform category) management. Every route requires
 * an authenticated admin; operators and patients are rejected by
 * `requireRole`.
 */
export function createAdminDepartmentsRouter(
  dependencies: AdminDepartmentsRouterDependencies,
): Router {
  const { authService, config, departmentService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await departmentService.listDepartments(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const department = await departmentService.createDepartment(
        adminActor(request),
        request.body ?? {},
      );
      response.status(201).json({ success: true, data: { department } });
    }),
  );

  router.get(
    "/:departmentId",
    asyncRoute(async (request, response) => {
      const department = await departmentService.getDepartment(
        request.params.departmentId,
      );
      response.status(200).json({ success: true, data: { department } });
    }),
  );

  router.patch(
    "/:departmentId",
    asyncRoute(async (request, response) => {
      const department = await departmentService.updateDepartment(
        adminActor(request),
        request.params.departmentId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { department } });
    }),
  );

  router.post(
    "/:departmentId/activate",
    asyncRoute(async (request, response) => {
      const department = await departmentService.activateDepartment(
        adminActor(request),
        request.params.departmentId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { department } });
    }),
  );

  router.post(
    "/:departmentId/deactivate",
    asyncRoute(async (request, response) => {
      const department = await departmentService.deactivateDepartment(
        adminActor(request),
        request.params.departmentId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { department } });
    }),
  );

  return router;
}
