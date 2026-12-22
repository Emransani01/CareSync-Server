import { Router, type Request } from "express";

import type {
  AccountAdminActor,
  AccountAdminService,
} from "../accounts/accountAdminService.js";
import type { AuthService } from "../auth/authService.js";
import type { AuthConfig } from "../config/auth.js";
import { createAuthenticateMiddleware } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/authorize.js";
import { AppError } from "../utils/appError.js";
import { asyncRoute } from "../utils/asyncRoute.js";

export interface AdminAccountsRouterDependencies {
  authService: AuthService;
  config: AuthConfig;
  accountService: AccountAdminService;
}

function adminActor(request: Request): AccountAdminActor {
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
 * Admin-only account lifecycle management. Administrator accounts are
 * protected from suspension, deactivation, deletion, and role changes.
 */
export function createAdminAccountsRouter(
  dependencies: AdminAccountsRouterDependencies,
): Router {
  const { authService, config, accountService } = dependencies;
  const router = Router();
  const authenticate = createAuthenticateMiddleware({ authService, config });
  router.use(authenticate, requireRole("admin"));

  router.get(
    "/",
    asyncRoute(async (request, response) => {
      const result = await accountService.listAccounts(request.query);
      response.status(200).json({ success: true, data: result });
    }),
  );

  router.get(
    "/:userId",
    asyncRoute(async (request, response) => {
      const account = await accountService.getAccount(request.params.userId);
      response.status(200).json({ success: true, data: { account } });
    }),
  );

  router.post(
    "/:userId/suspend",
    asyncRoute(async (request, response) => {
      const account = await accountService.suspendAccount(
        adminActor(request),
        request.params.userId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { account } });
    }),
  );

  router.post(
    "/:userId/reactivate",
    asyncRoute(async (request, response) => {
      const account = await accountService.reactivateAccount(
        adminActor(request),
        request.params.userId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { account } });
    }),
  );

  router.patch(
    "/:userId/role",
    asyncRoute(async (request, response) => {
      const account = await accountService.changeRole(
        adminActor(request),
        request.params.userId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: { account } });
    }),
  );

  router.post(
    "/:userId/revoke-sessions",
    asyncRoute(async (request, response) => {
      const result = await accountService.revokeSessions(
        adminActor(request),
        request.params.userId,
        request.body ?? {},
      );
      response.status(200).json({ success: true, data: result });
    }),
  );

  return router;
}
