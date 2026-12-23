import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type { PaymentService } from "../payments/paymentService.js";
import type {
  PaymentRecoveryActor,
  PaymentRecoveryService,
} from "../payments/paymentRecoveryService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AdminPaymentsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  paymentService: PaymentService;
  recoveryService: PaymentRecoveryService;
}

function adminActor(request: Request): PaymentRecoveryActor {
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
 * Admin-only payment reconciliation and durable recovery inspection.
 * Mounted at `/api/v1/admin/payments`.
 */
export function createAdminPaymentsRouter(
  dependencies: AdminPaymentsRouterDependencies,
): Router {
  const { authService, config, paymentService, recoveryService } =
    dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("admin"));

  router.post(
    "/:paymentId/reconcile",
    asyncRoute(async (request, response) => {
      const result = await paymentService.reconcilePayment(
        adminActor(request).actorId,
        request.params.paymentId,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/recoveries",
    asyncRoute(async (request, response) => {
      const result = await recoveryService.listRecoveries(
        adminActor(request),
        request.query,
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/recoveries/:recoveryId",
    asyncRoute(async (request, response) => {
      const recovery = await recoveryService.getRecovery(
        adminActor(request),
        request.params.recoveryId,
      );
      response.status(200).json({ success: true, data: { recovery } });
    }),
  );

  router.post(
    "/recoveries/:recoveryId/resolve",
    asyncRoute(async (request, response) => {
      const recovery = await recoveryService.resolveRecovery(
        adminActor(request),
        request.params.recoveryId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { recovery } });
    }),
  );

  return router;
}
