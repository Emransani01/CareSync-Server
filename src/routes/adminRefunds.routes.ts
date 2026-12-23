import { Router, type Request } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type { RefundService } from "../refunds/refundService.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AdminRefundsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  refundService: RefundService;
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
    return {
      ...(request.body as Record<string, unknown>),
      idempotencyKey: headerKey,
    };
  }
  return request.body;
}

/**
 * Admin-only refund mechanics. Refund eligibility/cancellation-fee policy is
 * deliberately not encoded here; an administrator supplies the amount and
 * reason explicitly.
 */
export function createAdminRefundsRouter(
  dependencies: AdminRefundsRouterDependencies,
): Router {
  const { authService, config, refundService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });

  router.use(authenticate, requireRole("admin"));

  router.post(
    "/",
    asyncRoute(async (request, response) => {
      const result = await refundService.createRefund(
        authContext(request).userId,
        withIdempotencyHeader(request),
      );
      const status =
        result.providerStatus === "completed"
          ? 201
          : result.providerStatus === "processing"
            ? 202
            : 200;
      response.status(status).json({ success: true, data: result });
    }),
  );

  router.get(
    "/payment/:paymentId",
    asyncRoute(async (request, response) => {
      const items = await refundService.listRefundsByPaymentId(
        String(request.params.paymentId),
      );
      response.status(200).json({ success: true, data: { items } });
    }),
  );

  // Resolves a provider-pending/processing refund (PAY-001) and resumes
  // unfinished provider work safely.
  router.post(
    "/:refundId/reconcile",
    asyncRoute(async (request, response) => {
      const result = await refundService.reconcileRefund(
        authContext(request).userId,
        String(request.params.refundId),
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:refundId",
    asyncRoute(async (request, response) => {
      const refund = await refundService.getRefund(
        String(request.params.refundId),
      );
      response.status(200).json({ success: true, data: { refund } });
    }),
  );

  return router;
}
