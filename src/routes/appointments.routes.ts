import { Router, type Request } from "express";

import type { AppointmentService } from "../appointments/appointmentService.js";
import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AppointmentsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  appointmentService: AppointmentService;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

function withIdempotencyHeader(request: Request): unknown {
  const headerKey = request.header("idempotency-key");
  if (!headerKey) {
    return request.body;
  }
  if (
    typeof request.body === "object" &&
    request.body !== null &&
    !Array.isArray(request.body)
  ) {
    return { ...(request.body as Record<string, unknown>), idempotencyKey: headerKey };
  }
  return request.body;
}

/**
 * Patient appointment endpoints mounted at `/api/v1/appointments`.
 */
export function createAppointmentsRouter(
  dependencies: AppointmentsRouterDependencies,
): Router {
  const { authService, config, appointmentService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("patient"));

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.createAppointment(
        authContext(request).userId,
        withIdempotencyHeader(request),
      );
      response.status(201).json({ success: true, data: { appointment } });
    }),
  );

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await appointmentService.listPatientAppointments(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:appointmentId",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.getAppointmentForActor(
        authContext(request).userId,
        "patient",
        String(request.params.appointmentId),
      );
      response.status(200).json({ success: true, data: { appointment } });
    }),
  );

  router.post(
    "/:appointmentId/cancel",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.cancelAppointment(
        authContext(request).userId,
        "patient",
        String(request.params.appointmentId),
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { appointment } });
    }),
  );

  router.post(
    "/:appointmentId/reschedule",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.rescheduleAppointment(
        authContext(request).userId,
        String(request.params.appointmentId),
        withIdempotencyHeader(request),
      );
      response.status(200).json({ success: true, data: { appointment } });
    }),
  );

  return router;
}
