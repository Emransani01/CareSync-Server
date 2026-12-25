import { Router, type Request } from "express";

import type { AppointmentService } from "../appointments/appointmentService.js";
import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AdminAppointmentsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  appointmentService: AppointmentService;
}

function adminUserId(request: Request): string {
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
  return request.auth.userId;
}

/**
 * Admin-only platform-wide appointment oversight. Read-only: there are no
 * admin mutation/cancellation actions here, and each read is audit-logged.
 * Mounted at `/api/v1/admin/appointments`.
 */
export function createAdminAppointmentsRouter(
  dependencies: AdminAppointmentsRouterDependencies,
): Router {
  const { authService, config, appointmentService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await appointmentService.listAdminAppointments(
        adminUserId(request),
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:appointmentId",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.getAdminAppointment(
        adminUserId(request),
        request.params.appointmentId,
      );
      response.status(200).json({ success: true, data: { appointment } });
    }),
  );

  return router;
}
