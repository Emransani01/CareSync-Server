import { Router } from "express";

import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import type { PaymentService } from "../payments/paymentService.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AdminTransactionsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  paymentService: PaymentService;
}

/**
 * Admin-only platform-wide payment transaction audit endpoint. Mounted at
 * `/api/v1/admin/transactions`.
 */
export function createAdminTransactionsRouter(
  dependencies: AdminTransactionsRouterDependencies,
): Router {
  const { authService, config, paymentService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await paymentService.listAdminTransactions(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  return router;
}
