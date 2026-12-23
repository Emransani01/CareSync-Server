import { Router, type Request, type RequestHandler } from "express";

import type { AppointmentService } from "../appointments/appointmentService.js";
import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type { PaymentService } from "../payments/paymentService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface OperatorAppointmentsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  appointmentService: AppointmentService;
  paymentService: PaymentService;
  requireVerifiedOperator: RequestHandler;
}

function authContext(request: Request) {
  if (!request.auth) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required.");
  }
  return request.auth;
}

/**
 * Operator appointment management endpoints mounted at
 * `/api/v1/operators/me` before the public discovery router.
 */
export function createOperatorAppointmentsRouter(
  dependencies: OperatorAppointmentsRouterDependencies,
): Router {
  const {
    authService,
    config,
    appointmentService,
    paymentService,
    requireVerifiedOperator,
  } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("operator"), requireVerifiedOperator);

  router.get(
    "/appointments/queue",
    asyncRoute(async (request, response) => {
      const result = await appointmentService.getOperatorQueue(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/appointments",
    asyncRoute(async (request, response) => {
      const result = await appointmentService.listOperatorAppointments(
        authContext(request).userId,
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/appointments/:appointmentId",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.getAppointmentForActor(
        authContext(request).userId,
        "operator",
        String(request.params.appointmentId),
      );
      response.status(200).json({ success: true, data: { appointment } });
    }),
  );

  router.post(
    "/appointments/:appointmentId/start",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.startAppointment(
        authContext(request).userId,
        String(request.params.appointmentId),
      );
      response.status(200).json({ success: true, data: { appointment } });
    }),
  );

  router.post(
    "/appointments/:appointmentId/complete",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.completeAppointment(
        authContext(request).userId,
        String(request.params.appointmentId),
      );
      response.status(200).json({ success: true, data: { appointment } });
    }),
  );

  router.patch(
    "/appointments/:appointmentId/attendance",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.markAttendance(
        authContext(request).userId,
        String(request.params.appointmentId),
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { appointment } });
    }),
  );

  router.post(
    "/appointments/:appointmentId/pay-at-clinic",
    asyncRoute(async (request, response) => {
      const result = await paymentService.collectPayAtClinicPayment(
        authContext(request).userId,
        String(request.params.appointmentId),
      );
      response.status(result.collected ? 201 : 200).json({
        success: true,
        data: result,
      });
    }),
  );

  router.post(
    "/appointments/:appointmentId/cancel",
    asyncRoute(async (request, response) => {
      const appointment = await appointmentService.cancelAppointment(
        authContext(request).userId,
        "operator",
        String(request.params.appointmentId),
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { appointment } });
    }),
  );

  return router;
}
